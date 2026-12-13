use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub id: String,
    pub root: PathBuf,
    pub label: String,
    pub total: u64,
    pub free: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    pub template: String,
    pub split: bool,
    pub xml: bool,
    pub proxy: bool,
    pub mtime: bool,
    pub clear_index: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Media {
    pub card: String,
    pub path: PathBuf,
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub time: DateTime<FixedOffset>,
    pub time_source: String,
    pub readonly: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub sources: Vec<Media>,
    pub target: PathBuf,
    pub group: usize,
    pub date: String,
    pub action: String,
    pub conflict: bool,
    #[serde(skip)]
    pub expected: Option<String>,
    #[serde(skip)]
    pub stamps: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Progress {
    pub phase: String,
    pub path: String,
    pub done: u64,
    pub total: u64,
    pub file_done: u64,
    pub file_total: u64,
    pub speed: f64,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Outcome {
    pub written: Vec<PathBuf>,
    pub existing: Vec<PathBuf>,
    pub deleted: Vec<PathBuf>,
    pub protected: Vec<PathBuf>,
    pub warnings: Vec<String>,
}
