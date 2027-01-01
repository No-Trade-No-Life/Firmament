//! The hot side of a dataset: one writable `SQLite` database per dataset.
//!
//! The hot database holds the rows that are still mutable. A dataset is one
//! table, so the database holds exactly one `data` table (plus its indexes).
//! Rows leave it the moment they cool past the current period: they are
//! exported to cold Parquet first, then deleted here. Dataset ids are validated
//! identifiers, so they are also safe path segments.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{Connection, OpenFlags, OptionalExtension, params, params_from_iter};
use serde::Serialize;
use serde_json::{Map, Value as Json};

use crate::cooling;
use crate::schema::{self, ColumnSpec, HOT_TABLE, TableSpec, Value};

/// State of the hot store of one dataset.
#[derive(Clone, Debug, Serialize)]
pub struct HotStat {
    /// Rows currently in the hot store.
    pub rows: i64,
    /// Rows old enough to be flushed on the next cooling pass.
    pub coolable_rows: i64,
    /// Oldest timestamp held in hot, if any.
    pub oldest_time: Option<String>,
    /// Newest timestamp held in hot, if any.
    pub newest_time: Option<String>,
}

/// What one ingest call changed.
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct IngestCounts {
    /// Rows inserted or replaced.
    pub upserted: i64,
    /// Rows removed from the hot window.
    pub deleted: i64,
}

#[derive(Debug, thiserror::Error)]
pub enum HotError {
    #[error("hot database operation failed")]
    Sqlite(#[from] rusqlite::Error),
    #[error("dataset state directory failed: {0}")]
    Files(#[source] std::io::Error),
    #[error("hot database lock is poisoned")]
    Poisoned,
    #[error("{0}")]
    Invalid(String),
}

/// The writable half of every dataset.
#[derive(Clone)]
pub struct HotStore {
    directory: Arc<PathBuf>,
    connections: Arc<Mutex<HashMap<String, Arc<Mutex<Connection>>>>>,
    read_connections: Arc<Mutex<HashMap<String, Arc<Mutex<Connection>>>>>,
}

impl std::fmt::Debug for HotStore {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("HotStore").finish_non_exhaustive()
    }
}

impl HotStore {
    /// Opens (or creates) the directory holding every hot database.
    ///
    /// # Errors
    ///
    /// Returns an error when the directory cannot be created.
    pub fn new(directory: PathBuf) -> Result<Self, HotError> {
        std::fs::create_dir_all(&directory).map_err(HotError::Files)?;
        Ok(Self {
            directory: Arc::new(directory),
            connections: Arc::new(Mutex::new(HashMap::new())),
            read_connections: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    /// The `SQLite` file backing one dataset.
    pub fn database_path(&self, dataset_id: &str) -> PathBuf {
        self.directory.join(format!("{dataset_id}.sqlite3"))
    }

    /// Creates the hot database of a new dataset.
    ///
    /// # Errors
    ///
    /// Returns an error when the file or its table cannot be created.
    pub fn create(&self, dataset_id: &str, table: &TableSpec) -> Result<(), HotError> {
        self.apply_schema(dataset_id, table)?;
        self.ensure_flush_index(dataset_id)
    }

    /// Creates the missing hot table of a dataset, leaving existing rows alone.
    ///
    /// # Errors
    ///
    /// Returns an error when the hot database cannot be opened or written.
    pub fn apply_schema(&self, dataset_id: &str, table: &TableSpec) -> Result<(), HotError> {
        let connection = self.connection(dataset_id)?;
        let mut guard = lock(&connection)?;
        for statement in schema::create_statements(table) {
            guard.execute_batch(&statement)?;
        }
        seed_row_count_meta(&mut guard)?;
        Ok(())
    }

    /// Ensures the partial `_flush` index exists on a dataset's hot table.
    ///
    /// Existing multi-gigabyte hot databases build this index lazily inside
    /// their own cooling task rather than during startup so they cannot block
    /// server readiness or other datasets.
    ///
    /// # Errors
    ///
    /// Returns an error when the hot database cannot be queried or updated.
    pub fn ensure_flush_index(&self, dataset_id: &str) -> Result<(), HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        let exists: bool = guard.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'data_flush')",
            [],
            |row| row.get::<_, i64>(0).map(|value| value != 0),
        )?;
        if !exists {
            guard.execute_batch(&schema::flush_index_statement())?;
        }
        Ok(())
    }

    /// Runs one ingest batch: keyed upserts plus explicit keyed deletes.
    ///
    /// # Errors
    ///
    /// Returns an error when a row does not match the declared schema or the
    /// transaction cannot be committed.
    pub fn ingest(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        upsert: &[Map<String, Json>],
        delete: &[Map<String, Json>],
    ) -> Result<IngestCounts, HotError> {
        let key_columns = table.key_columns().map_err(HotError::Invalid)?;
        let mut rows = Vec::with_capacity(upsert.len());
        for row in upsert {
            let mut values = Vec::with_capacity(table.columns.len());
            for column in &table.columns {
                values.push(
                    schema::coerce(column, row.get(&column.name)).map_err(HotError::Invalid)?,
                );
            }
            rows.push(values);
        }
        let mut keys = Vec::with_capacity(delete.len());
        for row in delete {
            let mut values = Vec::with_capacity(key_columns.len());
            for column in &key_columns {
                let value =
                    schema::coerce(column, row.get(&column.name)).map_err(HotError::Invalid)?;
                values.push(value);
            }
            keys.push(values);
        }

        self.write(dataset_id, table, rows, keys)
    }

    /// Inserts rows that are already coerced to their declared types; the
    /// Parquet import path lands here.
    ///
    /// # Errors
    ///
    /// Returns an error when the transaction cannot be committed.
    pub fn insert_typed(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        rows: Vec<Vec<Value>>,
    ) -> Result<IngestCounts, HotError> {
        self.write(dataset_id, table, rows, Vec::new())
    }

    fn write(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        rows: Vec<Vec<Value>>,
        keys: Vec<Vec<Value>>,
    ) -> Result<IngestCounts, HotError> {
        let connection = self.connection(dataset_id)?;
        let mut guard = lock(&connection)?;
        let transaction = guard.transaction()?;
        let mut counts = IngestCounts::default();
        if !rows.is_empty() {
            let names = table
                .columns
                .iter()
                .map(|column| format!("\"{}\"", column.name))
                .collect::<Vec<_>>()
                .join(", ");
            let placeholders = (1..=table.columns.len() + 1)
                .map(|index| format!("?{index}"))
                .collect::<Vec<_>>()
                .join(", ");
            let updates = table
                .columns
                .iter()
                .map(|column| format!("\"{}\" = excluded.\"{}\"", column.name, column.name))
                .collect::<Vec<_>>();
            let key = table
                .primary_key
                .iter()
                .map(|name| format!("\"{name}\""))
                .collect::<Vec<_>>()
                .join(", ");
            let statement = format!(
                "INSERT INTO \"{HOT_TABLE}\" (\"_flush\", {names}) VALUES ({placeholders}) ON CONFLICT ({key}) DO UPDATE SET {}, \"_flush\" = NULL",
                updates.join(", ")
            );
            let mut prepared = transaction.prepare(&statement)?;
            for values in rows {
                let mut parameters = Vec::with_capacity(values.len() + 1);
                parameters.push(Value::Null.to_sql());
                parameters.extend(values.iter().map(Value::to_sql));
                prepared.execute(params_from_iter(parameters.iter()))?;
                counts.upserted += 1;
            }
        }
        if !keys.is_empty() {
            let predicate = table
                .primary_key
                .iter()
                .enumerate()
                .map(|(index, name)| format!("\"{name}\" = ?{}", index + 1))
                .collect::<Vec<_>>()
                .join(" AND ");
            let statement = format!("DELETE FROM \"{HOT_TABLE}\" WHERE {predicate}");
            let mut prepared = transaction.prepare(&statement)?;
            for values in keys {
                if prepared.execute(params_from_iter(values.iter().map(Value::to_sql)))? > 0 {
                    counts.deleted += 1;
                }
            }
        }
        transaction.commit()?;
        Ok(counts)
    }

    /// Sums up the hot store of a dataset.
    ///
    /// # Errors
    ///
    /// Returns an error when the hot table cannot be read.
    pub fn stats(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        boundary: &str,
    ) -> Result<HotStat, HotError> {
        let connection = self.read_connection(dataset_id)?;
        let guard = lock(&connection)?;
        let time = format!("\"{}\"", table.time_column);
        let rows: i64 = match guard
            .query_row(
                "SELECT \"row_count\" FROM \"_meta\" WHERE \"id\" = 1",
                [],
                |row| row.get(0),
            )
            .optional()
        {
            Ok(Some(count)) => count,
            _ => guard.query_row(
                &format!("SELECT COUNT(*) FROM \"{HOT_TABLE}\""),
                [],
                |row| row.get(0),
            )?,
        };
        let oldest: Option<String> = guard
            .query_row(
                &format!("SELECT {time} FROM \"{HOT_TABLE}\" ORDER BY {time} ASC LIMIT 1"),
                [],
                |row| row.get(0),
            )
            .optional()?;
        let newest: Option<String> = guard
            .query_row(
                &format!("SELECT {time} FROM \"{HOT_TABLE}\" ORDER BY {time} DESC LIMIT 1"),
                [],
                |row| row.get(0),
            )
            .optional()?;
        let coolable_rows = if rows <= 0 || oldest.as_deref().is_none_or(|value| value >= boundary)
        {
            0
        } else if newest.as_deref().is_some_and(|value| value < boundary) {
            let flushed: i64 = guard.query_row(
                &format!("SELECT COUNT(*) FROM \"{HOT_TABLE}\" WHERE \"_flush\" IS NOT NULL"),
                [],
                |row| row.get(0),
            )?;
            (rows - flushed).max(0)
        } else {
            guard.query_row(
                &format!(
                    "SELECT COUNT(*) FROM \"{HOT_TABLE}\" WHERE \"_flush\" IS NULL AND {time} < ?1"
                ),
                [boundary],
                |row| row.get(0),
            )?
        };
        Ok(HotStat {
            rows,
            coolable_rows,
            oldest_time: oldest,
            newest_time: newest,
        })
    }

    /// Finds the oldest bucket holding rows past the cooling boundary.
    ///
    /// Uses `data_time` directly (`ORDER BY time ASC LIMIT 1`) instead of
    /// grouping every coolable row, so a multi-gigabyte hot table returns in
    /// one index lookup.
    ///
    /// # Errors
    ///
    /// Returns an error when the table cannot be read.
    pub fn next_coolable_bucket(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        boundary: &str,
    ) -> Result<Option<String>, HotError> {
        let width = cooling::key_length(table.granularity) as i64;
        let time = format!("\"{}\"", table.time_column);
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        guard
            .query_row(
                &format!(
                    "SELECT substr({time}, 1, ?1) FROM \"{HOT_TABLE}\" WHERE {time} < ?2 AND \"_flush\" IS NULL ORDER BY {time} ASC LIMIT 1"
                ),
                params![width, boundary],
                |row| row.get(0),
            )
            .optional()
            .map_err(HotError::Sqlite)
    }

    /// Claims every coolable row of one bucket for a pass and reports how many
    /// rows that is.
    ///
    /// # Errors
    ///
    /// Returns an error when the bucket key is invalid or the claim cannot be
    /// written.
    pub fn claim_bucket(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        bucket: &str,
        boundary: &str,
        pass: i64,
    ) -> Result<i64, HotError> {
        let Some(next) = bucket_upper_bound(bucket) else {
            return Err(HotError::Invalid(format!("invalid bucket key {bucket}")));
        };
        let upper = if next.as_str() < boundary {
            next.as_str()
        } else {
            boundary
        };
        let time = format!("\"{}\"", table.time_column);
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        let changed = guard.execute(
            &format!(
                "UPDATE \"{HOT_TABLE}\" SET \"_flush\" = ?1 WHERE {time} >= ?2 AND {time} < ?3 AND \"_flush\" IS NULL"
            ),
            params![pass, bucket, upper],
        )?;
        Ok(changed as i64)
    }

    /// Inserts the rows of an existing cold partition into the hot table under
    /// a pass, so a rewrite can merge them with the claimed rows. Rows that
    /// already exist (the newly written ones) win; the partition copy only
    /// fills the gaps.
    ///
    /// # Errors
    ///
    /// Returns an error when the rows cannot be written.
    pub fn merge_partition(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        rows: &[Vec<Value>],
        pass: i64,
    ) -> Result<i64, HotError> {
        let connection = self.connection(dataset_id)?;
        let mut guard = lock(&connection)?;
        let transaction = guard.transaction()?;
        let names = table
            .columns
            .iter()
            .map(|column| format!("\"{}\"", column.name))
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = (1..=table.columns.len() + 1)
            .map(|index| format!("?{index}"))
            .collect::<Vec<_>>()
            .join(", ");
        let key = table
            .primary_key
            .iter()
            .map(|name| format!("\"{name}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let statement = format!(
            "INSERT INTO \"{HOT_TABLE}\" (\"_flush\", {names}) VALUES ({placeholders}) ON CONFLICT ({key}) DO NOTHING"
        );
        let mut inserted = 0_i64;
        {
            let mut prepared = transaction.prepare(&statement)?;
            for values in rows {
                if values.len() != table.columns.len() {
                    return Err(HotError::Invalid(
                        "a merged row does not match the declared columns".to_owned(),
                    ));
                }
                let mut parameters = Vec::with_capacity(values.len() + 1);
                parameters.push(Value::Integer(pass).to_sql());
                parameters.extend(values.iter().map(Value::to_sql));
                inserted += prepared.execute(params_from_iter(parameters.iter()))? as i64;
            }
        }
        transaction.commit()?;
        Ok(inserted)
    }

    /// Reports whether any unclaimed row has crossed the cooling boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the table cannot be read.
    pub fn has_coolable_rows(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        boundary: &str,
    ) -> Result<bool, HotError> {
        let time = format!("\"{}\"", table.time_column);
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        let found: Option<i64> = guard
            .query_row(
                &format!(
                    "SELECT 1 FROM \"{HOT_TABLE}\" WHERE {time} < ?1 AND \"_flush\" IS NULL ORDER BY {time} ASC LIMIT 1"
                ),
                [boundary],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    /// Reads the hot window of one table, oldest first.
    ///
    /// # Errors
    ///
    /// Returns an error when the table cannot be read.
    pub fn rows(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        since: Option<&str>,
        limit: i64,
    ) -> Result<Vec<Vec<Value>>, HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        let names = table
            .columns
            .iter()
            .map(|column| format!("\"{}\"", column.name))
            .collect::<Vec<_>>()
            .join(", ");
        let statement = format!(
            "SELECT {names} FROM \"{HOT_TABLE}\" WHERE ?1 IS NULL OR \"{}\" >= ?1 ORDER BY \"{}\" ASC LIMIT ?2",
            table.time_column, table.time_column
        );
        let mut prepared = guard.prepare(&statement)?;
        let rows =
            prepared.query_map(rusqlite::params![since, limit], |row| read_row(row, table))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(HotError::Sqlite)
    }

    /// Reads the rows claimed by one pass, oldest first.
    ///
    /// # Errors
    ///
    /// Returns an error when the claimed rows cannot be read.
    pub fn claimed(
        &self,
        dataset_id: &str,
        table: &TableSpec,
        pass: i64,
    ) -> Result<Vec<Vec<Value>>, HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        let names = table
            .columns
            .iter()
            .map(|column| format!("\"{}\"", column.name))
            .collect::<Vec<_>>()
            .join(", ");
        let time_index = time_index(table);
        let statement = format!(
            "SELECT {names} FROM \"{HOT_TABLE}\" WHERE \"_flush\" = ?1 ORDER BY \"{}\" ASC",
            table.time_column
        );
        let mut prepared = guard.prepare(&statement)?;
        let rows = prepared.query_map([pass], |row| read_row(row, table))?;
        let rows = rows.collect::<Result<Vec<_>, _>>()?;
        for values in &rows {
            if !matches!(values.get(time_index), Some(Value::Timestamp(_))) {
                return Err(HotError::Invalid(
                    "the hot table holds a row without a timestamp".to_owned(),
                ));
            }
        }
        Ok(rows)
    }

    /// Releases the rows one pass claimed, after it failed.
    ///
    /// # Errors
    ///
    /// Returns an error when the release cannot be written.
    pub fn release(&self, dataset_id: &str, pass: i64) -> Result<(), HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        guard.execute(
            &format!("UPDATE \"{HOT_TABLE}\" SET \"_flush\" = NULL WHERE \"_flush\" = ?1"),
            [pass],
        )?;
        Ok(())
    }

    /// Releases claims left behind by a pass that died mid-flight.
    ///
    /// A rewrite is not atomic across partitions, so a stale claim does not mean
    /// the rows reached cold storage. They go back to the unclaimed pool and the
    /// next pass rewrites that bucket from scratch; rewriting is idempotent.
    ///
    /// # Errors
    ///
    /// Returns an error when the release cannot be written.
    pub fn release_stale_claims(&self, dataset_id: &str, pass: i64) -> Result<(), HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        guard.execute(
            &format!(
                "UPDATE \"{HOT_TABLE}\" SET \"_flush\" = NULL WHERE \"_flush\" IS NOT NULL AND \"_flush\" != ?1"
            ),
            [pass],
        )?;
        Ok(())
    }

    /// Deletes the rows of a batch that are now safely in cold storage.
    ///
    /// # Errors
    ///
    /// Returns an error when the deletion cannot be written.
    pub fn purge(&self, dataset_id: &str, pass: i64) -> Result<(), HotError> {
        let connection = self.connection(dataset_id)?;
        let guard = lock(&connection)?;
        guard.execute(
            &format!("DELETE FROM \"{HOT_TABLE}\" WHERE \"_flush\" = ?1"),
            [pass],
        )?;
        Ok(())
    }

    fn connection(&self, dataset_id: &str) -> Result<Arc<Mutex<Connection>>, HotError> {
        let mut connections = self.connections.lock().map_err(|_| HotError::Poisoned)?;
        if let Some(connection) = connections.get(dataset_id) {
            return Ok(Arc::clone(connection));
        }
        std::fs::create_dir_all(self.directory.as_ref()).map_err(HotError::Files)?;
        let connection = Connection::open(self.database_path(dataset_id))?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA synchronous = NORMAL;",
        )?;
        let connection = Arc::new(Mutex::new(connection));
        connections.insert(dataset_id.to_owned(), Arc::clone(&connection));
        Ok(connection)
    }

    fn read_connection(&self, dataset_id: &str) -> Result<Arc<Mutex<Connection>>, HotError> {
        let mut connections = self
            .read_connections
            .lock()
            .map_err(|_| HotError::Poisoned)?;
        if let Some(connection) = connections.get(dataset_id) {
            return Ok(Arc::clone(connection));
        }
        let path = self.database_path(dataset_id);
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.execute_batch(
            "PRAGMA busy_timeout = 5000;
             PRAGMA query_only = ON;",
        )?;
        let connection = Arc::new(Mutex::new(connection));
        connections.insert(dataset_id.to_owned(), Arc::clone(&connection));
        Ok(connection)
    }
}

fn seed_row_count_meta(connection: &mut Connection) -> Result<(), HotError> {
    let exists: Option<i64> = connection
        .query_row(
            "SELECT \"row_count\" FROM \"_meta\" WHERE \"id\" = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_some() {
        return Ok(());
    }
    let transaction =
        connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let seeded: Option<i64> = transaction
        .query_row(
            "SELECT \"row_count\" FROM \"_meta\" WHERE \"id\" = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if seeded.is_none() {
        let has_any: Option<i64> = transaction
            .query_row(
                &format!("SELECT 1 FROM \"{HOT_TABLE}\" LIMIT 1"),
                [],
                |row| row.get(0),
            )
            .optional()?;
        let count: i64 = if has_any.is_some() {
            transaction.query_row(
                &format!("SELECT COUNT(*) FROM \"{HOT_TABLE}\""),
                [],
                |row| row.get(0),
            )?
        } else {
            0
        };
        transaction.execute(
            "INSERT OR IGNORE INTO \"_meta\" (\"id\", \"row_count\") VALUES (1, ?1)",
            [count],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

/// The index of the timestamp column inside the declared columns.
pub fn time_index(table: &TableSpec) -> usize {
    table
        .columns
        .iter()
        .position(|column| column.name == table.time_column)
        .unwrap_or(0)
}

/// Formats the values of one row as a JSON object.
pub fn row_json(table: &TableSpec, values: &[Value]) -> serde_json::Map<String, Json> {
    let mut object = serde_json::Map::with_capacity(values.len());
    for (column, value) in table.columns.iter().zip(values) {
        object.insert(column.name.clone(), value.to_json());
    }
    object
}

/// Exclusive lexicographic upper bound for timestamps beginning with `bucket`.
///
/// Normalized timestamps are fixed-width ASCII UTC strings, so incrementing the
/// last byte (`2026-10-01` -> `2026-10-02`, `2026-10-09` -> `2026-10-0:`)
/// produces the exact prefix range `[bucket, upper)` that `SQLite` can serve
/// directly from `data_time`.
fn bucket_upper_bound(bucket: &str) -> Option<String> {
    let mut bytes = bucket.as_bytes().to_vec();
    let last = bytes.last_mut()?;
    if *last == u8::MAX || !last.is_ascii() {
        return None;
    }
    *last += 1;
    String::from_utf8(bytes).ok()
}

fn lock<'a>(
    connection: &'a Arc<Mutex<Connection>>,
) -> Result<MutexGuard<'a, Connection>, HotError> {
    connection.lock().map_err(|_| HotError::Poisoned)
}

fn read_row(row: &rusqlite::Row<'_>, table: &TableSpec) -> rusqlite::Result<Vec<Value>> {
    let mut values = Vec::with_capacity(table.columns.len());
    for (index, column) in table.columns.iter().enumerate() {
        let stored: rusqlite::types::Value = row.get(index)?;
        values.push(convert(index, column, stored)?);
    }
    Ok(values)
}

fn convert(
    index: usize,
    column: &ColumnSpec,
    stored: rusqlite::types::Value,
) -> rusqlite::Result<Value> {
    Value::from_sql(column, stored).map_err(|message| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Null,
            Box::new(std::io::Error::other(message)),
        )
    })
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::HotStore;
    use crate::schema::{ColumnSpec, ColumnType, Granularity, TableSpec};

    fn column(name: &str, column_type: ColumnType) -> ColumnSpec {
        ColumnSpec {
            name: name.to_owned(),
            column_type,
            nullable: false,
        }
    }

    fn klines() -> TableSpec {
        TableSpec {
            primary_key: vec!["symbol".to_owned(), "updated_at".to_owned()],
            time_column: "updated_at".to_owned(),
            granularity: Granularity::Day,
            columns: vec![
                column("symbol", ColumnType::Text),
                column("updated_at", ColumnType::Timestamp),
                column("close", ColumnType::Real),
            ],
        }
    }

    fn store() -> (TempDir, HotStore) {
        let state = TempDir::new().expect("state directory");
        let store = HotStore::new(state.path().to_path_buf()).expect("store");
        store.create("demo", &klines()).expect("schema");
        (state, store)
    }

    fn row(
        symbol: &str,
        timestamp: &str,
        close: f64,
    ) -> serde_json::Map<String, serde_json::Value> {
        serde_json::json!({ "symbol": symbol, "updated_at": timestamp, "close": close })
            .as_object()
            .expect("object")
            .clone()
    }

    #[test]
    fn upserts_replace_by_primary_key() {
        let (_state, store) = store();
        let counts = store
            .ingest(
                "demo",
                &klines(),
                &[
                    row("BTCUSDT", "2026-10-01T00:00:00Z", 1.0),
                    row("BTCUSDT", "2026-10-01T00:00:00Z", 2.0),
                ],
                &[],
            )
            .expect("ingest");
        assert_eq!(counts.upserted, 2);
        let rows = store.rows("demo", &klines(), None, 10).expect("rows");
        assert_eq!(rows.len(), 1, "same key replaces the row");
        assert_eq!(rows[0][2], crate::schema::Value::Real(2.0));
    }

    #[test]
    fn claims_are_isolated_by_pass_and_releasable() {
        let (_state, store) = store();
        store
            .ingest(
                "demo",
                &klines(),
                &[row("BTCUSDT", "2026-09-01T00:00:00Z", 1.0)],
                &[],
            )
            .expect("ingest");
        let table = klines();
        assert_eq!(
            store
                .claim_bucket(
                    "demo",
                    &table,
                    "2026-09-01",
                    "2026-10-01T00:00:00.000000Z",
                    3
                )
                .expect("claim"),
            1
        );
        let claimed = store.claimed("demo", &table, 3).expect("claimed");
        assert_eq!(claimed.len(), 1);
        store.release("demo", 3).expect("release");
        assert!(
            store
                .claimed("demo", &table, 3)
                .expect("claimed")
                .is_empty()
        );
        assert_eq!(store.rows("demo", &table, None, 10).expect("rows").len(), 1);
    }

    #[test]
    fn writes_take_back_a_claimed_row() {
        let (_state, store) = store();
        let table = klines();
        store
            .ingest(
                "demo",
                &table,
                &[row("BTCUSDT", "2026-09-01T00:00:00Z", 1.0)],
                &[],
            )
            .expect("ingest");
        store
            .claim_bucket(
                "demo",
                &table,
                "2026-09-01",
                "2026-10-01T00:00:00.000000Z",
                1,
            )
            .expect("claim");
        store
            .ingest(
                "demo",
                &table,
                &[row("BTCUSDT", "2026-09-01T00:00:00Z", 9.0)],
                &[],
            )
            .expect("rewrite");
        assert!(
            store
                .claimed("demo", &table, 1)
                .expect("claimed")
                .is_empty(),
            "a rewrite clears the claim so the new version is flushed again"
        );
    }

    #[test]
    fn bucket_range_claim_respects_prefix_and_cooling_boundary() {
        let (_state, store) = store();
        let mut monthly = klines();
        monthly.granularity = Granularity::Month;
        store.create("monthly", &monthly).expect("schema");
        store
            .ingest(
                "monthly",
                &monthly,
                &[
                    row("BTCUSDT", "2026-09-30T23:59:59Z", 1.0),
                    row("BTCUSDT", "2026-10-01T00:00:00Z", 2.0),
                    row("BTCUSDT", "2026-10-04T23:59:59Z", 3.0),
                    row("BTCUSDT", "2026-10-05T00:00:00Z", 4.0),
                ],
                &[],
            )
            .expect("ingest");

        let boundary = "2026-10-05T00:00:00.000000Z";
        assert!(
            store
                .has_coolable_rows("monthly", &monthly, boundary)
                .expect("has coolable")
        );
        assert_eq!(
            store
                .next_coolable_bucket("monthly", &monthly, boundary)
                .expect("next")
                .as_deref(),
            Some("2026-09")
        );
        // Bucket ending in '9' uses ':' as its exclusive ASCII prefix upper bound.
        assert_eq!(
            store
                .claim_bucket("monthly", &monthly, "2026-09", boundary, 1)
                .expect("claim september"),
            1
        );
        assert_eq!(
            store
                .next_coolable_bucket("monthly", &monthly, boundary)
                .expect("next october")
                .as_deref(),
            Some("2026-10")
        );
        // Straddling bucket is clamped at the cooling boundary.
        assert_eq!(
            store
                .claim_bucket("monthly", &monthly, "2026-10", boundary, 2)
                .expect("claim october"),
            2
        );
        assert!(
            !store
                .has_coolable_rows("monthly", &monthly, boundary)
                .expect("boundary row stays hot")
        );
    }

    #[test]
    fn ensure_flush_index_backfills_legacy_tables_idempotently() {
        let state = TempDir::new().expect("state directory");
        let store = HotStore::new(state.path().to_path_buf()).expect("store");
        store.apply_schema("legacy", &klines()).expect("schema");
        store.ensure_flush_index("legacy").expect("creates index");
        store
            .ensure_flush_index("legacy")
            .expect("idempotent second call");
    }

    #[test]
    fn row_count_meta_tracks_inserts_upserts_merges_deletes_and_legacy_seeding() {
        let (state, store) = store();
        let table = klines();

        // Empty table stats
        let empty = store
            .stats("demo", &table, "2026-10-02T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(empty.rows, 0);
        assert_eq!(empty.coolable_rows, 0);
        assert_eq!(empty.oldest_time, None);
        assert_eq!(empty.newest_time, None);

        // Insert 2 rows + upsert conflict on existing row (count must stay 2, not 3)
        store
            .ingest(
                "demo",
                &table,
                &[
                    row("BTC", "2026-10-01T01:00:00Z", 100.0),
                    row("ETH", "2026-10-02T01:00:00Z", 200.0),
                ],
                &[],
            )
            .expect("insert");
        store
            .ingest(
                "demo",
                &table,
                &[row("BTC", "2026-10-01T01:00:00Z", 105.0)],
                &[],
            )
            .expect("upsert conflict");

        let partial = store
            .stats("demo", &table, "2026-10-02T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(partial.rows, 2);
        assert_eq!(partial.coolable_rows, 1);
        assert_eq!(
            partial.oldest_time.as_deref(),
            Some("2026-10-01T01:00:00.000000Z")
        );
        assert_eq!(
            partial.newest_time.as_deref(),
            Some("2026-10-02T01:00:00.000000Z")
        );

        // Boundary beyond newest -> all rows coolable via O(1) short-circuit
        let all_coolable = store
            .stats("demo", &table, "2026-10-03T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(all_coolable.rows, 2);
        assert_eq!(all_coolable.coolable_rows, 2);

        // Boundary before oldest -> 0 coolable via O(1) short-circuit
        let none_coolable = store
            .stats("demo", &table, "2026-10-01T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(none_coolable.rows, 2);
        assert_eq!(none_coolable.coolable_rows, 0);

        // Claim & purge one bucket -> count decrements to 1
        let claimed = store
            .claim_bucket(
                "demo",
                &table,
                "2026-10-01",
                "2026-10-02T00:00:00.000000Z",
                1,
            )
            .expect("claim");
        assert_eq!(claimed, 1);
        let while_claimed = store
            .stats("demo", &table, "2026-10-03T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(while_claimed.rows, 2);
        assert_eq!(while_claimed.coolable_rows, 1);
        store.purge("demo", 1).expect("purge");

        let after_purge = store
            .stats("demo", &table, "2026-10-03T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(after_purge.rows, 1);
        assert_eq!(after_purge.coolable_rows, 1);

        // Explicit delete -> count decrements to 0
        store
            .ingest(
                "demo",
                &table,
                &[],
                &[
                    serde_json::json!({ "symbol": "ETH", "updated_at": "2026-10-02T01:00:00Z" })
                        .as_object()
                        .expect("object")
                        .clone(),
                ],
            )
            .expect("delete");
        let after_delete = store
            .stats("demo", &table, "2026-10-03T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(after_delete.rows, 0);
        assert_eq!(after_delete.coolable_rows, 0);

        // Legacy database without _meta gets seeded accurately on apply_schema
        {
            let conn =
                rusqlite::Connection::open(state.path().join("legacy.sqlite3")).expect("open");
            conn.execute_batch(
                "CREATE TABLE \"data\" (\"_flush\" INTEGER, \"symbol\" TEXT NOT NULL, \"updated_at\" TEXT NOT NULL, \"close\" REAL NOT NULL);
                 CREATE UNIQUE INDEX \"data_primary_key\" ON \"data\" (\"symbol\", \"updated_at\");
                 CREATE INDEX \"data_time\" ON \"data\" (\"updated_at\");
                 INSERT INTO \"data\" VALUES (NULL, 'A', '2026-10-01T00:00:00.000000Z', 1.0);
                 INSERT INTO \"data\" VALUES (NULL, 'B', '2026-10-01T01:00:00.000000Z', 2.0);",
            )
            .expect("legacy setup");
        }
        store.apply_schema("legacy", &table).expect("apply_schema");
        let legacy_stats = store
            .stats("legacy", &table, "2026-10-02T00:00:00.000000Z")
            .expect("stats");
        assert_eq!(legacy_stats.rows, 2);
        assert_eq!(legacy_stats.coolable_rows, 2);
    }
}
