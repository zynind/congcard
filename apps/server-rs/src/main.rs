//! Raises the limit of open files and starts the server.

use congcard::config::Config;
use congcard::server::Server;
use std::process::ExitCode;

/// Every client needs a file descriptor, and the usual limit is meant for programs with a few files.
fn raise_file_limit() {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: both calls only access `limit`, which outlives them.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) == 0 {
            // macOS refuses more than this, whatever maximum it reports.
            let most = if cfg!(target_os = "macos") { 10_240 } else { limit.rlim_max };
            limit.rlim_cur = limit.rlim_cur.max(limit.rlim_max.min(most));
            libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
        }
    }
}

fn main() -> ExitCode {
    raise_file_limit();
    let result =
        Config::load().and_then(|config| Server::bind(config).and_then(Server::run).map_err(|error| error.to_string()));
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("congcard-server: {error}");
            ExitCode::FAILURE
        }
    }
}
