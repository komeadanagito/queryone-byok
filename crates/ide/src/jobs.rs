//! Scopes native file requests and running tools to their owning project and channel.
use crate::{process, tools, watch, Project, Search, Tool};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex},
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub type Output = Arc<dyn Fn(Value) -> bool + Send + Sync>;

#[derive(Deserialize)]
pub struct Completion {
    pub model: String,
    pub path: String,
    pub before: String,
    pub after: String,
}
type Suggestion = Pin<Box<dyn Future<Output = Result<String, String>> + Send>>;
type Complete = Arc<dyn Fn(Completion, CancellationToken) -> Suggestion + Send + Sync>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    Complete(Completion),
    Read {
        path: String,
    },
    Project {
        directory: Option<String>,
    },
    Format {
        path: String,
        text: String,
    },
    Setup {
        package: tools::Package,
    },
    Search {
        query: Search,
    },
    Watch,
    Service {
        tool: Tool,
        program: Option<String>,
        args: Option<Vec<String>>,
    },
    Debug {
        adapter: crate::Adapter,
        cwd: Option<String>,
    },
    Run {
        program: String,
        args: Vec<String>,
        cwd: Option<String>,
    },
    Write {
        data: String,
        #[serde(default)]
        session: u32,
    },
    Stop,
}

struct Job {
    root: PathBuf,
    stop: CancellationToken,
    input: mpsc::Sender<process::Input>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

#[derive(Clone)]
pub struct Ide {
    complete: Option<Complete>,
    jobs: Arc<Mutex<HashMap<String, Job>>>,
    pub home: PathBuf,
}

impl Ide {
    pub fn new(home: PathBuf) -> Self {
        Self {
            jobs: Default::default(),
            home,
            complete: None,
        }
    }

    pub fn with_completion<F, T>(mut self, complete: F) -> Self
    where
        F: Fn(Completion, CancellationToken) -> T + Send + Sync + 'static,
        T: Future<Output = Result<String, String>> + Send + 'static,
    {
        self.complete = Some(Arc::new(move |source, stop| {
            Box::pin(complete(source, stop))
        }));
        self
    }

    pub async fn request(
        &self,
        root: &Path,
        id: &str,
        request: Request,
        output: Option<Output>,
    ) -> Result<Value, String> {
        if id.is_empty() || id.len() > 128 {
            return Err("IDE channel requires an identifier".into());
        }
        if matches!(request, Request::Stop | Request::Write { .. }) {
            let jobs = self.jobs.lock().map_err(|_| "IDE job lookup failed")?;
            let Some(job) = jobs.get(id) else {
                return if matches!(request, Request::Stop) {
                    Ok(Value::Null)
                } else {
                    Err("IDE process exited".into())
                };
            };
            if job.root != root {
                return Err("IDE process belongs to another project".into());
            }
            if let Request::Write { data, session } = request {
                job.input
                    .try_send(process::Input { data, session })
                    .map_err(|e| format!("Write to IDE process: {e}"))?;
            } else {
                job.stop.cancel();
            }
            return Ok(Value::Null);
        }
        let project = Project::open(root)?;
        if let Request::Project { directory } = request {
            let home = self.home.clone();
            return tokio::task::spawn_blocking(move || {
                crate::runtime::inspect(&project, directory.as_deref(), &home)
            })
            .await
            .map_err(|error| error.to_string())?;
        }
        if let Request::Format { path, text } = request {
            return tools::format(&self.home, &project, &path, text)
                .await
                .map(Value::String);
        }
        if let Request::Read { path } = request {
            return tokio::task::spawn_blocking(move || project.read(&path).map(Value::String))
                .await
                .map_err(|e| e.to_string())?;
        }
        let stop = CancellationToken::new();
        let (input, queue) = mpsc::channel(256);
        let job = Job {
            root: root.to_owned(),
            stop: stop.clone(),
            input,
        };
        {
            let mut jobs = self
                .jobs
                .lock()
                .map_err(|_| "IDE job registration failed")?;
            if jobs.contains_key(id) {
                return Err("IDE channel is already running".into());
            }
            jobs.insert(id.to_owned(), job);
        }
        let jobs = Arc::downgrade(&self.jobs);
        let key = id.to_owned();
        let finish = move || {
            if let Some(jobs) = jobs.upgrade() {
                if let Ok(mut jobs) = jobs.lock() {
                    jobs.remove(&key);
                }
            }
        };
        if let Request::Complete(source) = request {
            let result = match &self.complete {
                Some(complete) => complete(source, stop).await.map(Value::String),
                None => Err("No inline completion provider available".into()),
            };
            finish();
            return result;
        }
        if let Request::Search { query } = request {
            return tokio::task::spawn_blocking(move || {
                let results = project.search_while(query, || !stop.is_cancelled());
                finish();
                results.map(|r| json!(r))
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        let Some(output) = output else {
            finish();
            return Err("IDE tool requires a live output channel".into());
        };
        if matches!(request, Request::Watch) {
            // Registration must finish before the editor can start its first disk read.
            let ready = tokio::task::spawn_blocking(move || watch::files(project, stop, output))
                .await
                .map_err(|e| e.to_string())
                .and_then(|f| f);
            return match ready {
                Ok(watch) => {
                    tokio::spawn(async move {
                        watch.await;
                        finish();
                    });
                    Ok(Value::Null)
                }
                Err(message) => {
                    finish();
                    Err(message)
                }
            };
        }
        if matches!(
            request,
            Request::Setup {
                package: tools::Package::JsDebug
            }
        ) {
            let home = self.home.clone();
            tokio::spawn(async move {
                let result = crate::node_debug::install(home, stop.clone()).await;
                if let Err(ref error) = result {
                    output(json!({"type":"stderr","text":error}));
                }
                // Removing the job also cancels its token, even after a successful install.
                let stopped = stop.is_cancelled();
                finish();
                output(json!({"type":"exit","code":i32::from(result.is_err()),"stopped":stopped}));
            });
            return Ok(Value::Null);
        }
        let mode = match &request {
            Request::Debug { adapter, .. } => adapter.mode(),
            Request::Service { .. } => process::Mode::Framed,
            _ => process::Mode::Text,
        };
        let spawn = match request {
            Request::Run { program, args, cwd } => {
                process::run(&project, &self.home, program, args, cwd)
            }
            Request::Setup { package } => {
                tools::install(&self.home, package).and_then(process::spawn)
            }
            Request::Debug { adapter, cwd } => project
                .directory(cwd.as_deref())
                .and_then(|dir| process::spawn(adapter.command(&self.home, &dir))),
            Request::Service {
                tool,
                program,
                args,
            } => {
                let mut command = tools::service(&self.home, tool, program, args);
                command.current_dir(project.root());
                process::spawn(command)
            }
            _ => unreachable!(),
        };
        match spawn {
            Ok(child) => {
                tokio::spawn(async move {
                    let result = process::supervise(child, queue, output.clone(), stop, mode).await;
                    finish();
                    output(result);
                });
                Ok(Value::Null)
            }
            Err(error) => {
                finish();
                Err(error)
            }
        }
    }
}
