use crate::download::{cleanup_part_paths, JobToken};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobTransfer {
    pub bytes: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStepView {
    pub label: String,
    pub detail: String,
    pub status: String,
    pub progress: Option<u32>,
    pub speed: u64,
    pub remaining: Option<usize>,
    pub count_progress: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<JobTransfer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobPackMeta {
    pub name: String,
    pub format: String,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub name: String,
    pub status: String, // queued | running | paused | pausing | cancelling | done | failed | cancelled
    pub detail: String,
    pub progress: Option<u32>,
    pub speed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining: Option<usize>,
    #[serde(default)]
    pub priority: bool,
    #[serde(default)]
    pub user_paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<JobTransfer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack: Option<JobPackMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steps: Option<Vec<JobStepView>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_options: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_review: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing_files: Option<Value>,
}

pub fn is_active_status(status: &str) -> bool {
    matches!(
        status,
        "queued" | "running" | "paused" | "pausing" | "cancelling"
    )
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgressEvent {
    pub id: String,
    pub progress: Option<u32>,
    pub speed: u64,
    pub remaining: Option<usize>,
    pub detail: String,
    pub transfer: Option<JobTransfer>,
    pub steps: Vec<Value>,
}

pub type JobRunnerFn = Arc<
    dyn Fn(JobHandle) -> Pin<Box<dyn Future<Output = Result<Option<String>, String>> + Send>>
        + Send
        + Sync,
>;

struct JobEntry {
    view: JobView,
    key: Option<String>,
    runner: JobRunnerFn,
    token: Option<Arc<JobToken>>,
    tracked_parts: Arc<Mutex<Vec<PathBuf>>>,
    user_stopped: Option<&'static str>, // "paused" | "cancelled"
}

type OnChangeCb = Arc<dyn Fn() + Send + Sync>;
type OnProgressCb = Arc<dyn Fn(JobProgressEvent) + Send + Sync>;

struct Inner {
    items: Vec<JobEntry>,
    current_id: Option<String>,
    paused: bool,
    on_change: OnChangeCb,
    on_progress: OnProgressCb,
}

#[derive(Clone)]
pub struct JobManager {
    inner: Arc<Mutex<Inner>>,
}

#[derive(Clone)]
pub struct JobHandle {
    job_id: String,
    token: Arc<JobToken>,
    manager: JobManager,
    last_emit: Arc<Mutex<Instant>>,
}

impl JobHandle {
    pub fn job_id(&self) -> &str {
        &self.job_id
    }

    pub fn token(&self) -> Arc<JobToken> {
        Arc::clone(&self.token)
    }

    pub fn set_pack_review(&self, review: Option<Value>, detail: Option<&str>) {
        let cb = {
            let mut g = match self.manager.inner.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if let Some(entry) = g.items.iter_mut().find(|it| it.view.id == self.job_id) {
                entry.view.pack_review = review.clone();
                if review.is_some() {
                    entry.view.status = "paused".into();
                    entry.view.speed = 0;
                    if let Some(d) = detail {
                        entry.view.detail = d.to_string();
                    }
                } else if entry.view.status == "paused" {
                    entry.view.status = "running".into();
                    if let Some(d) = detail {
                        entry.view.detail = d.to_string();
                    }
                }
            }
            Arc::clone(&g.on_change)
        };
        cb();
    }

    pub async fn checkpoint(&self) -> Result<(), String> {
        self.token.checkpoint().await
    }

    pub fn update(&self, detail: impl Into<String>, progress: Option<u32>) {
        let detail_s = detail.into();
        let cb = {
            let mut g = match self.manager.inner.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if let Some(entry) = g.items.iter_mut().find(|it| it.view.id == self.job_id) {
                entry.view.detail = detail_s;
                if let Some(p) = progress {
                    entry.view.progress = Some(p.min(100));
                }
                entry.view.speed = 0;
                entry.view.transfer = None;
            }
            Arc::clone(&g.on_change)
        };
        cb();
    }

    pub fn report_transfer(
        &self,
        detail: Option<&str>,
        bytes: u64,
        total: u64,
        speed: u64,
        remaining: Option<usize>,
    ) {
        let now = Instant::now();
        {
            if let Ok(mut last) = self.last_emit.lock() {
                if now.duration_since(*last) < Duration::from_millis(160) && bytes < total {
                    return;
                }
                *last = now;
            }
        }
        let progress = if total > 0 {
            Some(((bytes.saturating_mul(100) / total) as u32).min(100))
        } else {
            None
        };
        let event_and_cb = {
            let mut g = match self.manager.inner.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            let global_paused = g.paused;
            let entry = match g.items.iter_mut().find(|it| it.view.id == self.job_id) {
                Some(e) if e.view.status == "running" => e,
                _ => return,
            };
            if let Some(d) = detail {
                entry.view.detail = d.to_string();
            }
            entry.view.progress = progress;
            entry.view.speed = if global_paused || self.token.is_paused() {
                0
            } else {
                speed
            };
            entry.view.remaining = remaining;
            entry.view.transfer = if total > 0 {
                Some(JobTransfer { bytes, total })
            } else {
                None
            };
            let ev = JobProgressEvent {
                id: entry.view.id.clone(),
                progress: entry.view.progress,
                speed: entry.view.speed,
                remaining: entry.view.remaining,
                detail: entry.view.detail.clone(),
                transfer: entry.view.transfer.clone(),
                steps: Vec::new(),
            };
            (ev, Arc::clone(&g.on_progress))
        };
        (event_and_cb.1)(event_and_cb.0);
    }

    pub fn report_percent(&self, detail: &str, pct: u32, speed: u64, remaining: Option<usize>) {
        let now = Instant::now();
        {
            if let Ok(mut last) = self.last_emit.lock() {
                if now.duration_since(*last) < Duration::from_millis(160) && pct < 100 {
                    return;
                }
                *last = now;
            }
        }
        let event_and_cb = {
            let mut g = match self.manager.inner.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            let global_paused = g.paused;
            let entry = match g.items.iter_mut().find(|it| it.view.id == self.job_id) {
                Some(e) if e.view.status == "running" => e,
                _ => return,
            };
            let clamped = pct.min(100);
            entry.view.detail = detail.to_string();
            entry.view.progress = Some(entry.view.progress.unwrap_or(0).max(clamped));
            entry.view.speed = if global_paused || self.token.is_paused() {
                0
            } else {
                speed
            };
            entry.view.remaining = remaining;
            entry.view.transfer = None;
            let ev = JobProgressEvent {
                id: entry.view.id.clone(),
                progress: entry.view.progress,
                speed: entry.view.speed,
                remaining: entry.view.remaining,
                detail: entry.view.detail.clone(),
                transfer: None,
                steps: Vec::new(),
            };
            (ev, Arc::clone(&g.on_progress))
        };
        (event_and_cb.1)(event_and_cb.0);
    }
}

impl JobManager {
    pub fn new(on_change: OnChangeCb, on_progress: OnProgressCb) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                items: Vec::new(),
                current_id: None,
                paused: false,
                on_change,
                on_progress,
            })),
        }
    }

    pub fn snapshot(&self) -> (Vec<JobView>, bool) {
        let g = self.inner.lock().unwrap();
        (g.items.iter().map(|e| e.view.clone()).collect(), g.paused)
    }

    pub fn has_active_jobs(&self) -> bool {
        self.inner
            .lock()
            .map(|g| g.items.iter().any(|e| is_active_status(&e.view.status)))
            .unwrap_or(false)
    }

    #[allow(dead_code)]
    pub fn has_instance_job(&self, instance_id: &str) -> bool {
        let suffix = format!("/{instance_id}");
        self.inner
            .lock()
            .map(|g| {
                g.items.iter().any(|e| {
                    e.key
                        .as_deref()
                        .map(|k| k.ends_with(&suffix))
                        .unwrap_or(false)
                        && is_active_status(&e.view.status)
                })
            })
            .unwrap_or(false)
    }

    pub fn add(
        &self,
        name: String,
        key: Option<String>,
        pack: Option<JobPackMeta>,
        runner: JobRunnerFn,
    ) -> String {
        let (id, cb) = {
            let mut g = self.inner.lock().unwrap();
            if let Some(k) = &key {
                if let Some(existing) = g
                    .items
                    .iter()
                    .find(|it| it.key.as_deref() == Some(k.as_str()) && is_active_status(&it.view.status))
                {
                    return existing.view.id.clone();
                }
            }
            let id = uuid::Uuid::new_v4().to_string();
            g.items.insert(
                0,
                JobEntry {
                    view: JobView {
                        id: id.clone(),
                        key: key.clone(),
                        name,
                        status: "queued".into(),
                        detail: String::new(),
                        progress: Some(0),
                        speed: 0,
                        remaining: None,
                        priority: false,
                        user_paused: false,
                        transfer: None,
                        pack,
                        steps: None,
                        instance_id: None,
                        pack_options: None,
                        pack_review: None,
                        missing_files: None,
                    },
                    key,
                    runner,
                    token: None,
                    tracked_parts: Arc::new(Mutex::new(Vec::new())),
                    user_stopped: None,
                },
            );
            trim_items(&mut g.items);
            (id, Arc::clone(&g.on_change))
        };
        cb();
        self.pump();
        id
    }

    pub fn pump(&self) {
        let next = {
            let mut g = self.inner.lock().unwrap();
            if g.paused || g.current_id.is_some() {
                return;
            }
            // Pick prioritized queued item first, else oldest queued item (last in Vec since newest is unshifted)
            let idx = g
                .items
                .iter()
                .position(|it| it.view.status == "queued" && it.view.priority)
                .or_else(|| g.items.iter().rposition(|it| it.view.status == "queued"));
            let Some(i) = idx else {
                return;
            };
            let entry = &mut g.items[i];
            let token = Arc::new(JobToken::with_tracked_parts(Arc::clone(&entry.tracked_parts)));
            let tracked_parts = Arc::clone(&entry.tracked_parts);
            entry.view.status = "running".into();
            entry.view.priority = false;
            entry.user_stopped = None;
            entry.token = Some(Arc::clone(&token));
            let id = entry.view.id.clone();
            let runner = Arc::clone(&entry.runner);
            g.current_id = Some(id.clone());
            (id, token, tracked_parts, runner, Arc::clone(&g.on_change))
        };

        let (id, token, tracked_parts, runner, cb) = next;
        cb();

        let mgr = self.clone();
        let handle = JobHandle {
            job_id: id.clone(),
            token,
            manager: self.clone(),
            last_emit: Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1))),
        };

        tokio::spawn(async move {
            let result = runner(handle).await;
            let (should_cleanup_parts, on_change) = {
                let mut g = mgr.inner.lock().unwrap();
                let mut cancelled_final = false;
                if let Some(entry) = g.items.iter_mut().find(|it| it.view.id == id) {
                    entry.token = None;
                    entry.view.speed = 0;
                    entry.view.transfer = None;
                    match result {
                        Ok(maybe_inst_id) => {
                            if entry.user_stopped == Some("cancelled") {
                                entry.view.status = "cancelled".into();
                                entry.view.detail = "已取消".into();
                                cancelled_final = true;
                            } else if entry.user_stopped == Some("paused") {
                                entry.view.status = "paused".into();
                                entry.view.user_paused = true;
                                entry.view.detail = "已暂停".into();
                            } else {
                                if let Some(inst) = maybe_inst_id {
                                    entry.view.instance_id = Some(inst);
                                }
                                entry.view.status = "done".into();
                                entry.view.progress = Some(100);
                                entry.view.detail = "已完成".into();
                            }
                        }
                        Err(err) => {
                            if err == "__CANCELLED__" {
                                if entry.user_stopped == Some("paused") {
                                    entry.view.status = "paused".into();
                                    entry.view.user_paused = true;
                                    entry.view.detail = "已暂停".into();
                                } else {
                                    entry.view.status = "cancelled".into();
                                    entry.view.detail = "已取消".into();
                                    cancelled_final = true;
                                }
                            } else {
                                entry.view.status = "failed".into();
                                entry.view.detail = err;
                            }
                        }
                    }
                    entry.user_stopped = None;
                }
                if g.current_id.as_deref() == Some(id.as_str()) {
                    g.current_id = None;
                }
                trim_items(&mut g.items);
                (cancelled_final, Arc::clone(&g.on_change))
            };
            if should_cleanup_parts {
                cleanup_part_paths(&tracked_parts);
            }
            on_change();
            mgr.pump();
        });
    }

    pub fn set_global_pause(&self, paused: bool) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            g.paused = paused;
            if let Some(cid) = g.current_id.clone() {
                if let Some(entry) = g.items.iter_mut().find(|it| it.view.id == cid) {
                    if let Some(tok) = &entry.token {
                        tok.set_paused(paused);
                    }
                    if paused {
                        entry.view.status = "paused".into();
                        entry.view.speed = 0;
                    } else if entry.view.status == "paused" {
                        entry.view.status = "running".into();
                    }
                }
            }
            Arc::clone(&g.on_change)
        };
        cb();
        if !paused {
            self.pump();
        }
    }

    pub fn pause_task(&self, id: &str) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            let is_current = g.current_id.as_deref() == Some(id);
            if let Some(entry) = g.items.iter_mut().find(|it| it.view.id == id) {
                if entry.view.user_paused {
                    return;
                }
                if is_current {
                    entry.user_stopped = Some("paused");
                    entry.view.status = "pausing".into();
                    entry.view.speed = 0;
                    entry.view.priority = false;
                    if let Some(tok) = &entry.token {
                        tok.cancel_for_pause();
                    }
                } else if entry.view.status == "queued" {
                    entry.view.status = "paused".into();
                    entry.view.user_paused = true;
                    entry.view.priority = false;
                    entry.view.detail = "已暂停".into();
                } else {
                    return;
                }
            } else {
                return;
            }
            Arc::clone(&g.on_change)
        };
        cb();
    }

    pub fn resume_task(&self, id: &str) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            if let Some(entry) = g
                .items
                .iter_mut()
                .find(|it| it.view.id == id && it.view.status == "paused" && it.view.user_paused)
            {
                entry.user_stopped = None;
                entry.view.status = "queued".into();
                entry.view.user_paused = false;
                entry.view.detail.clear();
                entry.view.progress = Some(0);
            } else {
                return;
            }
            Arc::clone(&g.on_change)
        };
        cb();
        self.pump();
    }

    pub fn cancel_task(&self, id: &str) {
        let (cleanup_now, cb) = {
            let mut g = self.inner.lock().unwrap();
            let is_current = g.current_id.as_deref() == Some(id);
            let mut to_clean: Option<Arc<Mutex<Vec<PathBuf>>>> = None;
            if let Some(entry) = g.items.iter_mut().find(|it| {
                it.view.id == id && matches!(it.view.status.as_str(), "queued" | "running" | "paused")
            }) {
                if is_current {
                    entry.user_stopped = Some("cancelled");
                    entry.view.status = "cancelling".into();
                    entry.view.speed = 0;
                    entry.view.priority = false;
                    if let Some(tok) = &entry.token {
                        tok.cancel();
                    }
                } else {
                    entry.view.status = "cancelled".into();
                    entry.view.user_paused = false;
                    entry.view.priority = false;
                    entry.view.detail = "已取消".into();
                    to_clean = Some(Arc::clone(&entry.tracked_parts));
                }
            } else {
                return;
            }
            (to_clean, Arc::clone(&g.on_change))
        };
        if let Some(parts) = cleanup_now {
            cleanup_part_paths(&parts);
        }
        cb();
    }

    pub fn prioritize_task(&self, id: &str) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            if !g
                .items
                .iter()
                .any(|it| it.view.id == id && it.view.status == "queued")
            {
                return;
            }
            for it in &mut g.items {
                it.view.priority = it.view.id == id;
            }
            Arc::clone(&g.on_change)
        };
        cb();
        self.pump();
    }

    pub fn retry_task(&self, id: &str) -> Result<String, String> {
        let (new_id, cb) = {
            let mut g = self.inner.lock().unwrap();
            let entry = g
                .items
                .iter_mut()
                .find(|it| {
                    it.view.id == id && matches!(it.view.status.as_str(), "failed" | "cancelled")
                })
                .ok_or("该任务当前不可重试")?;
            entry.user_stopped = None;
            entry.view.status = "queued".into();
            entry.view.detail.clear();
            entry.view.progress = Some(0);
            entry.view.speed = 0;
            entry.view.user_paused = false;
            entry.view.missing_files = None;
            (entry.view.id.clone(), Arc::clone(&g.on_change))
        };
        cb();
        self.pump();
        Ok(new_id)
    }

    pub fn dismiss_task(&self, id: &str) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            let before = g.items.len();
            g.items.retain(|it| it.view.id != id || is_active_status(&it.view.status));
            if g.items.len() == before {
                return;
            }
            Arc::clone(&g.on_change)
        };
        cb();
    }

    pub fn clear_finished(&self) {
        let cb = {
            let mut g = self.inner.lock().unwrap();
            g.items.retain(|it| is_active_status(&it.view.status));
            Arc::clone(&g.on_change)
        };
        cb();
    }
}

fn trim_items(items: &mut Vec<JobEntry>) {
    let mut kept = Vec::with_capacity(items.len());
    for (idx, item) in items.drain(..).enumerate() {
        if idx < 40 || is_active_status(&item.view.status) {
            kept.push(item);
        }
    }
    *items = kept;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn runs_queued_job_to_completion() {
        let changes = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&changes);
        let mgr = JobManager::new(
            Arc::new(move || {
                c.fetch_add(1, Ordering::Relaxed);
            }),
            Arc::new(|_| {}),
        );

        let id = mgr.add(
            "安装测试".into(),
            Some("install/test".into()),
            None,
            Arc::new(|h| {
                Box::pin(async move {
                    h.update("下载中", Some(50));
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    Ok(Some("inst-123".into()))
                })
            }),
        );

        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            let (views, _) = mgr.snapshot();
            if views[0].status == "done" {
                assert_eq!(views[0].id, id);
                assert_eq!(views[0].instance_id.as_deref(), Some("inst-123"));
                assert_eq!(views[0].progress, Some(100));
                return;
            }
        }
        panic!("job did not finish");
    }

    #[tokio::test]
    async fn supports_pause_resume_and_cancel() {
        let mgr = JobManager::new(Arc::new(|| {}), Arc::new(|_| {}));
        mgr.set_global_pause(true);

        let id1 = mgr.add(
            "任务 1".into(),
            None,
            None,
            Arc::new(|_| Box::pin(async { Ok(None) })),
        );
        let id2 = mgr.add(
            "任务 2".into(),
            None,
            None,
            Arc::new(|_| Box::pin(async { Ok(None) })),
        );

        mgr.pause_task(&id1);
        let (views, paused) = mgr.snapshot();
        assert!(paused);
        assert_eq!(
            views.iter().find(|v| v.id == id1).unwrap().status,
            "paused"
        );

        mgr.cancel_task(&id2);
        let (views, _) = mgr.snapshot();
        assert_eq!(
            views.iter().find(|v| v.id == id2).unwrap().status,
            "cancelled"
        );

        mgr.resume_task(&id1);
        mgr.set_global_pause(false);
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            let (views, _) = mgr.snapshot();
            if views.iter().find(|v| v.id == id1).unwrap().status == "done" {
                mgr.clear_finished();
                assert!(mgr.snapshot().0.is_empty());
                return;
            }
        }
        panic!("resumed job did not complete");
    }

    #[tokio::test]
    async fn cancelling_paused_job_cleans_up_tracked_part_files() {
        let tmp = std::env::temp_dir().join(format!("pizza-job-cancel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let part_file = tmp.join("mod.jar.part");

        let mgr = JobManager::new(Arc::new(|| {}), Arc::new(|_| {}));
        let part_clone = part_file.clone();
        let id = mgr.add(
            "下载测试模组".into(),
            None,
            None,
            Arc::new(move |h| {
                let p = part_clone.clone();
                Box::pin(async move {
                    let tok = h.token();
                    tok.track_part(&p);
                    std::fs::write(&p, b"partial-bytes").unwrap();
                    tok.wait_cancelled().await;
                    Err("__CANCELLED__".into())
                })
            }),
        );

        // Wait for job to start and create the .part file
        for _ in 0..40 {
            if part_file.is_file() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert!(part_file.is_file());

        // Pause keeps the .part file
        mgr.pause_task(&id);
        for _ in 0..40 {
            let (views, _) = mgr.snapshot();
            if views[0].status == "paused" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert!(part_file.is_file(), "pausing should preserve .part file");

        // Now cancel the paused job — must delete .part immediately
        mgr.cancel_task(&id);
        assert!(!part_file.exists(), "cancelling paused job must clean up .part file");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
