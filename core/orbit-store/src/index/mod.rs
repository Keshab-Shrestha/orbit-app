//! The read-only reader of source folders (M1c, ADR-025).
//!
//! A source is read only while `enabled` is true. The reader walks the folder, parses `.md`, `.markdown` and `.txt`
//! files and keeps a copy of the text in the store. It never writes, renames or touches a file in the folder.
//! Disabling or removing the source deletes every copy. No network call and no model call happens here.
mod docs;
mod parse;
mod sync;
mod walk;

pub(crate) use docs::{DocLink, nodes as document_nodes, links as document_links, search as search_documents};
pub(crate) use parse::{LinkKind, file_stem};
pub use sync::SyncReport;
pub(crate) use sync::{purge_for_source, too_broad};

/// Characters of one file that the store keeps and indexes.
pub const MAX_TEXT_CHARS: usize = 50_000;
/// Documents written in one transaction. One lock hold per batch, so a list call is never blocked for a whole walk.
const BATCH: usize = 100;

#[cfg(test)]
pub(crate) use {
    docs::{Doc, Pending},
    parse::parse as parse_for_test,
};
