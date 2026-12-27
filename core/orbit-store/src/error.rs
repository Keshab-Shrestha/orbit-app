use std::fmt;

pub type Result<T> = std::result::Result<T, Error>;

/// Typed errors. The caller maps them to HTTP codes. Messages never hold row text beyond the field name.
#[derive(Debug)]
pub enum Error {
    /// The input broke a rule. `field` names it.
    Invalid { field: &'static str, message: String },
    NotFound { what: &'static str },
    /// The input is well formed but the world refuses it (for example a folder that does not exist). `code` is for the client.
    Rejected { code: &'static str, message: String },
    /// The input is valid but the state of the data refuses it.
    Conflict { code: &'static str, message: String },
    /// The file was written by a newer Orbit.
    SchemaTooNew { found: u32, known: u32 },
    /// A stored value does not parse. The file was changed by hand or is damaged.
    Corrupt(String),
    Db(rusqlite::Error),
    Io(std::io::Error),
}

impl Error {
    pub(crate) fn invalid(field: &'static str, message: impl Into<String>) -> Self {
        Self::Invalid { field, message: message.into() }
    }

    pub(crate) fn rejected(code: &'static str, message: impl Into<String>) -> Self {
        Self::Rejected { code, message: message.into() }
    }

    pub(crate) fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::Conflict { code, message: message.into() }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid { field, message } => write!(f, "{field}: {message}"),
            Self::NotFound { what } => write!(f, "no such {what}"),
            Self::Conflict { message, .. } | Self::Rejected { message, .. } => f.write_str(message),
            Self::SchemaTooNew { found, known } => {
                write!(f, "the data file has schema {found}, this Orbit knows schema {known}: update Orbit")
            }
            Self::Corrupt(what) => write!(f, "stored data is damaged: {what}"),
            Self::Db(e) => write!(f, "database error: {e}"),
            Self::Io(e) => write!(f, "file error: {e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::Db(e)
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
