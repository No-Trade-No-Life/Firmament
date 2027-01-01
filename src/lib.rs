#![forbid(unsafe_code)]

mod cold;
mod cooling;
mod crypto;
mod db;
mod files;
mod flush;
mod hot;
mod linkit;
mod resources;
mod schema;
mod web;

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use auth_mini_axum::{AuthMiniLayer, JwksCachePolicy};
use chrono::Utc;
use tokio::sync::{Mutex, Semaphore, mpsc};
use tokio::time::{Instant, MissedTickBehavior};

use cold::{ColdStore, S3ColdStore};
use db::{Database, Dataset};
use resources::ResourceMonitor;

/// How often the sweeper looks for rows that cooled out of the current period.
const COOLING_INTERVAL: Duration = Duration::from_secs(60);

/// A failed pass is retried automatically only after this long, so a broken
/// bucket does not turn into a busy loop.
const FAILURE_BACKOFF_SECONDS: i64 = 600;

/// Maximum buckets encoding and uploading concurrently across all datasets.
///
/// Permits are acquired per bucket rather than per pass so a huge dataset
/// yields to waiting datasets after every bucket, while peak in-flight memory
/// stays bounded on a small host.
const COOLING_CONCURRENCY: usize = 4;

/// Blocking pool ceiling on the isolated cooling runtime so hot `SQLite` and
/// Parquet work never starves the HTTP server runtime.
const COOLING_BLOCKING_THREADS: usize = 16;

/// Non-blocking handle used by HTTP handlers to nudge the cooling scheduler.
#[derive(Clone, Debug)]
pub struct CoolingWake {
    sender: mpsc::UnboundedSender<WakeRequest>,
}

#[derive(Debug)]
enum WakeRequest {
    Dataset { id: String, manual: bool },
}

impl CoolingWake {
    fn channel() -> (Self, mpsc::UnboundedReceiver<WakeRequest>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        (Self { sender }, receiver)
    }

    /// Creates a wake handle that discards notifications (used in tests).
    #[cfg(test)]
    pub(crate) fn noop() -> Self {
        let (wake, _receiver) = Self::channel();
        wake
    }

    /// Schedules an immediate cooling check for one dataset without touching
    /// any other dataset.
    pub fn dataset(&self, id: impl Into<String>, manual: bool) {
        let _ = self.sender.send(WakeRequest::Dataset {
            id: id.into(),
            manual,
        });
    }
}

#[derive(Clone, Debug)]
pub struct App {
    database: Database,
    resources: Arc<Mutex<ResourceMonitor>>,
}

#[derive(Debug, thiserror::Error)]
pub enum HttpServerError {
    #[error("failed to prepare Firmament data directory")]
    DataDirectory(#[source] std::io::Error),
    #[error("failed to initialize Firmament database")]
    Database(#[from] db::DatabaseError),
    #[error("failed to initialize Auth Mini verification")]
    Auth(#[from] auth_mini_axum::AuthMiniError),
    #[error("HTTP server I/O error")]
    Io(#[from] std::io::Error),
}

impl App {
    /// Creates Firmament from its deliberately small, user-home based runtime state.
    ///
    /// # Errors
    ///
    /// Returns an error when the home directory, encryption key or state
    /// databases cannot be used.
    pub fn from_home() -> Result<Self, HttpServerError> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let state_directory = home.join(".firmament");
        std::fs::create_dir_all(&state_directory).map_err(HttpServerError::DataDirectory)?;
        let database = Database::open(&state_directory)?;
        let resources = Arc::new(Mutex::new(ResourceMonitor::new(database.database_path())));
        Ok(Self {
            database,
            resources,
        })
    }

    /// Serves the embedded web application and its API.
    ///
    /// # Errors
    ///
    /// Returns an error when the socket cannot bind or the server exits unexpectedly.
    pub async fn serve(self, address: SocketAddr) -> Result<(), HttpServerError> {
        let auth = AuthMiniLayer::from_issuer_background(
            "https://auth.ntnl.io",
            "firma.ntnl.io",
            JwksCachePolicy::default(),
        )?;
        let cold: Arc<dyn ColdStore> = Arc::new(S3ColdStore::new(self.database.clone()));
        let (wake, receiver) = CoolingWake::channel();
        spawn_cooling(self.database.clone(), Arc::clone(&cold), receiver);
        let app = web::router(self.database, self.resources, cold, auth, wake);
        let listener = tokio::net::TcpListener::bind(address).await?;
        axum::serve(listener, app).await?;
        Ok(())
    }
}

/// Independent per-dataset cooling scheduler.
///
/// Each dataset runs in its own Tokio task with at most one active task per
/// dataset, so a slow or huge table never blocks other tables from being
/// checked or cooled.
#[derive(Clone)]
struct CoolingScheduler {
    database: Database,
    cold: Arc<dyn ColdStore>,
    active: Arc<StdMutex<HashSet<String>>>,
    bucket_permits: Arc<Semaphore>,
}

struct ActiveGuard {
    dataset_id: String,
    active: Arc<StdMutex<HashSet<String>>>,
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.lock() {
            active.remove(&self.dataset_id);
        }
    }
}

impl CoolingScheduler {
    fn new(database: Database, cold: Arc<dyn ColdStore>, concurrency: usize) -> Self {
        Self {
            database,
            cold,
            active: Arc::new(StdMutex::new(HashSet::new())),
            bucket_permits: Arc::new(Semaphore::new(concurrency.max(1))),
        }
    }

    /// Dispatches an independent cooling check for every dataset that does not
    /// already have a task in flight.
    async fn dispatch_all(&self) -> Vec<tokio::task::JoinHandle<()>> {
        let database = self.database.clone();
        let datasets = match tokio::task::spawn_blocking(move || database.list_datasets()).await {
            Ok(Ok(datasets)) => datasets,
            Ok(Err(error)) => {
                eprintln!("firmament: dataset listing failed: {error}");
                return Vec::new();
            }
            Err(error) => {
                eprintln!("firmament: dataset listing task failed: {error}");
                return Vec::new();
            }
        };
        let mut handles = Vec::new();
        for dataset in datasets {
            if let Some(handle) = self.spawn_dataset(dataset, false) {
                handles.push(handle);
            }
        }
        handles
    }

    /// Dispatches an independent cooling check for one specific dataset.
    async fn dispatch_one(
        &self,
        dataset_id: String,
        manual: bool,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let database = self.database.clone();
        let lookup_id = dataset_id.clone();
        let dataset = match tokio::task::spawn_blocking(move || database.dataset(&lookup_id)).await
        {
            Ok(Ok(Some(dataset))) => dataset,
            Ok(Ok(None)) => return None,
            Ok(Err(error)) => {
                eprintln!("firmament: {dataset_id} lookup failed: {error}");
                return None;
            }
            Err(error) => {
                eprintln!("firmament: {dataset_id} lookup task failed: {error}");
                return None;
            }
        };
        self.spawn_dataset(dataset, manual)
    }

    fn spawn_dataset(&self, dataset: Dataset, manual: bool) -> Option<tokio::task::JoinHandle<()>> {
        let guard = {
            let Ok(mut active) = self.active.lock() else {
                eprintln!("firmament: active dataset lock poisoned");
                return None;
            };
            if !active.insert(dataset.id.clone()) {
                return None;
            }
            ActiveGuard {
                dataset_id: dataset.id.clone(),
                active: Arc::clone(&self.active),
            }
        };
        let database = self.database.clone();
        let cold = Arc::clone(&self.cold);
        let bucket_permits = Arc::clone(&self.bucket_permits);
        Some(tokio::spawn(async move {
            let _guard = guard;
            cool_dataset(&database, cold.as_ref(), &dataset, manual, &bucket_permits).await;
        }))
    }
}

async fn cool_dataset(
    database: &Database,
    cold: &dyn ColdStore,
    dataset: &Dataset,
    manual: bool,
    bucket_permits: &Semaphore,
) {
    let check_database = database.clone();
    let check_dataset = dataset.clone();
    let ready = match tokio::task::spawn_blocking(move || {
        dataset_ready_to_cool(&check_database, &check_dataset, manual)
    })
    .await
    {
        Ok(ready) => ready,
        Err(error) => {
            eprintln!("firmament: {} check task failed: {error}", dataset.id);
            return;
        }
    };
    if !ready {
        return;
    }
    let trigger = if manual { "manual" } else { "schedule" };
    match flush::run_pass(database, cold, &dataset.id, trigger, Some(bucket_permits)).await {
        Ok(report) => eprintln!(
            "firmament: {} pass {} rewrote {} partitions ({} rows)",
            dataset.id, report.pass, report.partitions, report.rows
        ),
        Err(message) => eprintln!("firmament: {} cooling failed: {message}", dataset.id),
    }
}

fn dataset_ready_to_cool(database: &Database, dataset: &Dataset, manual: bool) -> bool {
    let now = Utc::now();
    match database.latest_flush(&dataset.id) {
        Ok(Some(flush)) if flush.status == "running" => return false,
        Ok(Some(flush))
            if !manual
                && flush.status == "failed"
                && now.timestamp() - flush.created_at < FAILURE_BACKOFF_SECONDS =>
        {
            return false;
        }
        Ok(_) => {}
        Err(error) => {
            eprintln!(
                "firmament: {} flush history unreadable: {error}",
                dataset.id
            );
            return false;
        }
    }
    // Existing hot databases create their partial `_flush` index here inside
    // their own task so a huge table never stalls startup or other tables.
    if let Err(error) = database.hot().ensure_flush_index(&dataset.id) {
        eprintln!("firmament: {} flush index failed: {error}", dataset.id);
        return false;
    }
    // A pass that died left claims behind. They are invisible to the coolable
    // lookup, so releasing them first prevents a crash from wedging a dataset.
    if let Err(error) = database.hot().release_stale_claims(&dataset.id, 0) {
        eprintln!("firmament: {} stale claims unreadable: {error}", dataset.id);
        return false;
    }
    let boundary = cooling::boundary(now, dataset.cadence)
        .to_rfc3339_opts(chrono::SecondsFormat::Micros, true);
    match database
        .hot()
        .has_coolable_rows(&dataset.id, &dataset.table, &boundary)
    {
        Ok(has_rows) => has_rows,
        Err(error) => {
            eprintln!("firmament: {} hot data unreadable: {error}", dataset.id);
            false
        }
    }
}

// Cooling runs on its own multi-threaded Tokio runtime isolated from the HTTP
// server: each dataset cools in an independent task, blocking SQLite/Parquet
// work stays in this runtime's blocking pool, and per-bucket permits keep peak
// memory bounded without letting one slow table head-of-line block any other.
fn spawn_cooling(
    database: Database,
    cold: Arc<dyn ColdStore>,
    mut receiver: mpsc::UnboundedReceiver<WakeRequest>,
) {
    let spawned = std::thread::Builder::new()
        .name("firmament-cooling-driver".to_owned())
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .max_blocking_threads(COOLING_BLOCKING_THREADS)
                .thread_name("firmament-cooling")
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(error) => {
                    eprintln!("firmament: cooling runtime failed: {error}");
                    return;
                }
            };
            runtime.block_on(async move {
                let scheduler = CoolingScheduler::new(database, cold, COOLING_CONCURRENCY);
                let mut interval =
                    tokio::time::interval_at(Instant::now() + COOLING_INTERVAL, COOLING_INTERVAL);
                interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
                loop {
                    tokio::select! {
                        _ = interval.tick() => {
                            let _ = scheduler.dispatch_all().await;
                        }
                        request = receiver.recv() => {
                            let Some(request) = request else {
                                break;
                            };
                            match request {
                                WakeRequest::Dataset { id, manual } => {
                                    let _ = scheduler.dispatch_one(id, manual).await;
                                }
                            }
                        }
                    }
                }
            });
        });
    if let Err(error) = spawned {
        eprintln!("firmament: cooling thread failed: {error}");
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use async_trait::async_trait;
    use aws_sdk_s3::primitives::ByteStream;
    use tempfile::TempDir;
    use tokio::sync::Notify;

    use super::CoolingScheduler;
    use crate::cold::{ColdError, ColdObjectBody, ColdObjectHead, ColdObjectMetadata, ColdStore};
    use crate::cooling::Cadence;
    use crate::db::Database;
    use crate::schema::{ColumnSpec, ColumnType, Granularity, TableSpec};

    #[derive(Default)]
    struct GatedColdStore {
        objects: StdMutex<HashMap<String, (Vec<u8>, String)>>,
        upload_log: StdMutex<Vec<String>>,
        blocked_prefix: Option<String>,
        entered: Arc<Notify>,
        release: Arc<Notify>,
    }

    impl GatedColdStore {
        fn blocking(prefix: &str) -> Self {
            Self {
                objects: StdMutex::new(HashMap::new()),
                upload_log: StdMutex::new(Vec::new()),
                blocked_prefix: Some(prefix.to_owned()),
                entered: Arc::new(Notify::new()),
                release: Arc::new(Notify::new()),
            }
        }

        fn uploads(&self) -> Vec<String> {
            self.upload_log.lock().expect("log").clone()
        }
    }

    #[async_trait]
    impl ColdStore for GatedColdStore {
        async fn put_object(
            &self,
            key: &str,
            bytes: Vec<u8>,
            metadata: &ColdObjectMetadata,
        ) -> Result<(), ColdError> {
            if self
                .blocked_prefix
                .as_deref()
                .is_some_and(|prefix| key.starts_with(prefix))
            {
                self.entered.notify_one();
                self.release.notified().await;
            }
            self.upload_log.lock().expect("log").push(key.to_owned());
            self.objects
                .lock()
                .expect("objects")
                .insert(key.to_owned(), (bytes, metadata.sha256.clone()));
            Ok(())
        }

        async fn head_object(&self, key: &str) -> Result<Option<ColdObjectHead>, ColdError> {
            Ok(self
                .objects
                .lock()
                .expect("objects")
                .get(key)
                .map(|(bytes, sha256)| ColdObjectHead {
                    size: bytes.len() as u64,
                    sha256: Some(sha256.clone()),
                }))
        }

        async fn get_object(&self, key: &str) -> Result<Option<ColdObjectBody>, ColdError> {
            Ok(self
                .objects
                .lock()
                .expect("objects")
                .get(key)
                .map(|(bytes, _)| ColdObjectBody {
                    size: bytes.len() as u64,
                    body: ByteStream::from(bytes.clone()),
                }))
        }
    }

    fn klines() -> TableSpec {
        TableSpec {
            primary_key: vec!["symbol".to_owned(), "updated_at".to_owned()],
            time_column: "updated_at".to_owned(),
            granularity: Granularity::Day,
            columns: vec![
                ColumnSpec {
                    name: "symbol".to_owned(),
                    column_type: ColumnType::Text,
                    nullable: false,
                },
                ColumnSpec {
                    name: "updated_at".to_owned(),
                    column_type: ColumnType::Timestamp,
                    nullable: false,
                },
                ColumnSpec {
                    name: "close".to_owned(),
                    column_type: ColumnType::Real,
                    nullable: false,
                },
            ],
        }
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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn slow_dataset_does_not_block_other_datasets_from_cooling() {
        let state = TempDir::new().expect("state directory");
        let database = Database::open(state.path()).expect("database");
        let table = klines();
        database
            .create_dataset("giant", "Giant", "", Cadence::Daily, &table)
            .expect("giant");
        database
            .create_dataset("small", "Small", "", Cadence::Daily, &table)
            .expect("small");
        database
            .hot()
            .ingest(
                "giant",
                &table,
                &[row("BTCUSDT", "2026-09-01T00:00:00Z", 1.0)],
                &[],
            )
            .expect("ingest giant");
        database
            .hot()
            .ingest(
                "small",
                &table,
                &[row("ETHUSDT", "2026-09-01T00:00:00Z", 2.0)],
                &[],
            )
            .expect("ingest small");

        let cold = Arc::new(GatedColdStore::blocking("datasets/giant/"));
        let scheduler = CoolingScheduler::new(database.clone(), cold.clone(), 4);

        let handles = scheduler.dispatch_all().await;
        assert_eq!(handles.len(), 2);

        // Wait until giant is stuck mid-upload.
        tokio::time::timeout(Duration::from_secs(5), cold.entered.notified())
            .await
            .expect("giant entered upload");

        // While giant is blocked, small must finish cooling independently.
        let mut small_done = false;
        for _ in 0..50 {
            if database.cold_files("small", 0).expect("small cold").len() == 1 {
                small_done = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            small_done,
            "small dataset must finish cooling while giant is blocked"
        );
        assert!(
            database
                .cold_files("giant", 0)
                .expect("giant still blocked")
                .is_empty()
        );

        // Duplicate dispatch while giant is still active must not start a second pass.
        assert!(
            scheduler
                .dispatch_one("giant".to_owned(), true)
                .await
                .is_none(),
            "same dataset runs at most one pass at a time"
        );

        cold.release.notify_one();
        for handle in handles {
            handle.await.expect("task joins");
        }
        assert_eq!(
            database.cold_files("giant", 0).expect("giant done").len(),
            1
        );
        assert_eq!(
            database.list_flushes("giant", 10).expect("flushes").len(),
            1
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn per_bucket_permits_let_small_dataset_interleave_between_giant_buckets() {
        let state = TempDir::new().expect("state directory");
        let database = Database::open(state.path()).expect("database");
        let table = klines();
        database
            .create_dataset("giant", "Giant", "", Cadence::Daily, &table)
            .expect("giant");
        database
            .create_dataset("small", "Small", "", Cadence::Daily, &table)
            .expect("small");
        database
            .hot()
            .ingest(
                "giant",
                &table,
                &[
                    row("BTCUSDT", "2026-09-01T00:00:00Z", 1.0),
                    row("BTCUSDT", "2026-09-02T00:00:00Z", 2.0),
                ],
                &[],
            )
            .expect("ingest giant");
        database
            .hot()
            .ingest(
                "small",
                &table,
                &[row("ETHUSDT", "2026-09-01T00:00:00Z", 3.0)],
                &[],
            )
            .expect("ingest small");

        // Even with concurrency = 1, releasing the permit between buckets lets
        // small run after giant's first bucket instead of waiting for its whole pass.
        let cold = Arc::new(GatedColdStore::blocking(
            "datasets/giant/2026-09-01.parquet",
        ));
        let scheduler = CoolingScheduler::new(database.clone(), cold.clone(), 1);

        let giant_handle = scheduler
            .dispatch_one("giant".to_owned(), false)
            .await
            .expect("giant starts");
        tokio::time::timeout(Duration::from_secs(5), cold.entered.notified())
            .await
            .expect("giant holds the only permit on bucket 1");

        let small_handle = scheduler
            .dispatch_one("small".to_owned(), false)
            .await
            .expect("small queues for next permit");
        // Give small time to reach the FIFO semaphore queue before releasing bucket 1.
        tokio::time::sleep(Duration::from_millis(50)).await;
        cold.release.notify_one();

        giant_handle.await.expect("giant finishes");
        small_handle.await.expect("small finishes");

        let uploads = cold.uploads();
        assert_eq!(
            uploads,
            vec![
                "datasets/giant/2026-09-01.parquet",
                "datasets/small/2026-09-01.parquet",
                "datasets/giant/2026-09-02.parquet",
            ],
            "small must interleave after giant's first bucket rather than waiting behind the whole pass"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn manual_trigger_bypasses_automatic_failure_backoff() {
        let state = TempDir::new().expect("state directory");
        let database = Database::open(state.path()).expect("database");
        let table = klines();
        database
            .create_dataset("bars", "Bars", "", Cadence::Daily, &table)
            .expect("bars");
        database
            .hot()
            .ingest(
                "bars",
                &table,
                &[row("BTCUSDT", "2026-09-01T00:00:00Z", 1.0)],
                &[],
            )
            .expect("ingest");
        let failed = database.begin_pass("bars", "schedule").expect("begin");
        database
            .finish_pass(&failed.id, "failed", 0, 0, 0, "transient s3 error")
            .expect("fail");

        let cold = Arc::new(GatedColdStore::default());
        let scheduler = CoolingScheduler::new(database.clone(), cold, 4);

        // Automatic sweep respects FAILURE_BACKOFF_SECONDS.
        for handle in scheduler.dispatch_all().await {
            handle.await.expect("auto sweep");
        }
        assert!(
            database
                .cold_files("bars", 0)
                .expect("still backed off")
                .is_empty()
        );

        // Manual trigger runs immediately and records trigger = "manual".
        if let Some(handle) = scheduler.dispatch_one("bars".to_owned(), true).await {
            handle.await.expect("manual pass");
        }
        assert_eq!(database.cold_files("bars", 0).expect("cooled").len(), 1);
        let latest = database
            .latest_flush("bars")
            .expect("latest")
            .expect("exists");
        assert_eq!(latest.status, "completed");
        assert_eq!(latest.trigger, "manual");
    }
}
