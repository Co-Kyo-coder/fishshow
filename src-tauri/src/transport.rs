use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{ChildStdout, Command, Stdio},
};

pub(crate) enum Output {
    HeadersAndBody,
    BodyAndStatus,
}

#[derive(Debug)]
pub(crate) enum Error {
    SystemDirectory,
    Start,
    Write,
    Read,
    TooLarge,
    Wait,
    Exit(Option<i32>),
}

pub(crate) fn quote(value: &str) -> String {
    format!(
        "\"{}\"",
        value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\r', "\\r")
            .replace('\n', "\\n")
            .replace('\t', "\\t")
    )
}

/// Callers validate the destination and choose protocol, proxy and timeouts.
/// Pass URLs, credentials and bodies in the stdin config, never in `options`.
pub(crate) fn request(
    config: &str,
    options: &[&str],
    output: Output,
    limit: usize,
) -> Result<Vec<u8>, Error> {
    transfer(config, options, output, limit, |stdout, bound| {
        let mut bytes = Vec::new();
        stdout
            .take(bound as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Error::Read)?;
        if bytes.len() > bound {
            return Err(Error::TooLarge);
        }
        Ok(bytes)
    })
}

#[derive(Debug)]
pub(crate) enum DownloadError {
    Http(u16),
    Transport(Error),
    Storage,
}

impl From<Error> for DownloadError {
    fn from(value: Error) -> Self {
        Self::Transport(value)
    }
}

/// Only write a complete HTTP 200 body to the sink. The caller discards the
/// temporary file on any error, including a late nonzero exit from curl.
pub(crate) fn download_to(
    config: &str,
    options: &[&str],
    limit: usize,
    destination: &mut impl Write,
) -> Result<(), DownloadError> {
    transfer(
        config,
        options,
        Output::HeadersAndBody,
        limit,
        |stdout, bound| {
            let mut input = BufReader::with_capacity(64 * 1024, stdout);
            copy_response(&mut input, destination, bound)
        },
    )
}

/// Stream one inclusive range, returning the complete representation's size.
/// A short final range is valid only when Content-Range proves it ends at EOF.
/// Discard bytes written by this request if it fails, including on curl exit.
pub(crate) fn download_range(
    config: &str,
    options: &[&str],
    start: u64,
    end: u64,
    limit: usize,
    destination: &mut impl Write,
) -> Result<u64, DownloadError> {
    let length = end
        .checked_sub(start)
        .and_then(|n| n.checked_add(1))
        .and_then(|n| usize::try_from(n).ok())
        .ok_or(Error::Read)?;
    if start >= limit as u64 {
        return Err(Error::TooLarge.into());
    }
    let span = format!("{start}-{end}");
    let mut args = options.to_vec();
    args.extend(["--range", span.as_str()]);
    transfer(
        config,
        &args,
        Output::HeadersAndBody,
        length,
        |stdout, _| {
            let mut input = BufReader::with_capacity(64 * 1024, stdout);
            copy_range(&mut input, destination, start, end, limit)
        },
    )
}

fn read_headers(
    input: &mut impl BufRead,
    expected: u16,
    mut inspect: impl FnMut(&[u8]) -> Result<(), Error>,
) -> Result<(), DownloadError> {
    // curl strips transfer framing. Bound the combined response headers,
    // including informational responses, separately from the media bytes.
    let mut header = input.by_ref().take(64 * 1024);
    let mut line = Vec::new();
    let mut status = None;
    loop {
        line.clear();
        header
            .read_until(b'\n', &mut line)
            .map_err(|_| Error::Read)?;
        if !line.ends_with(b"\n") {
            return Err(Error::Read.into());
        }
        if let Some(code) = status {
            if line == b"\r\n" || line == b"\n" {
                if code >= 200 {
                    return Ok(());
                }
                status = None;
            } else if code == expected {
                inspect(&line)?;
            }
        } else {
            let code = line
                .strip_prefix(b"HTTP/")
                .and_then(|s| s.split(|b| b.is_ascii_whitespace()).nth(1))
                .and_then(|s| std::str::from_utf8(s).ok())
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|code| (100..600).contains(code))
                .ok_or(Error::Read)?;
            if code >= 200 && code != expected {
                return Err(DownloadError::Http(code));
            }
            status = Some(code);
        }
    }
}

fn copy_response(
    input: &mut impl BufRead,
    destination: &mut impl Write,
    limit: usize,
) -> Result<(), DownloadError> {
    read_headers(input, 200, |_| Ok(()))?;
    copy_body(input, destination, limit).map(|_| ())
}

fn decimal(value: &str) -> Result<u64, Error> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::Read);
    }
    value.parse().map_err(|_| Error::Read)
}

fn copy_range(
    input: &mut impl BufRead,
    destination: &mut impl Write,
    start: u64,
    end: u64,
    limit: usize,
) -> Result<u64, DownloadError> {
    let mut range = None;
    let mut length = None;
    read_headers(input, 206, |line| {
        let colon = line.iter().position(|&b| b == b':').ok_or(Error::Read)?;
        let name = &line[..colon];
        if name.is_empty() || name.iter().any(u8::is_ascii_whitespace) {
            return Err(Error::Read);
        }
        let value = || std::str::from_utf8(line[colon + 1..].trim_ascii()).map_err(|_| Error::Read);
        if name.eq_ignore_ascii_case(b"Content-Range") {
            if range.is_some() {
                return Err(Error::Read);
            }
            let (unit, span) = value()?.split_once(' ').ok_or(Error::Read)?;
            let (bounds, total) = span.split_once('/').ok_or(Error::Read)?;
            let (first, last) = bounds.split_once('-').ok_or(Error::Read)?;
            let total = decimal(total)?;
            if !unit.eq_ignore_ascii_case("bytes")
                || start >= total
                || decimal(first)? != start
                || decimal(last)? != end.min(total - 1)
            {
                return Err(Error::Read);
            }
            if total > limit as u64 {
                return Err(Error::TooLarge);
            }
            range = Some(total);
        } else if name.eq_ignore_ascii_case(b"Content-Length") {
            if length.is_some() {
                return Err(Error::Read);
            }
            length = Some(decimal(value()?)?);
        } else if name.eq_ignore_ascii_case(b"Content-Encoding")
            && !value()?.eq_ignore_ascii_case("identity")
        {
            return Err(Error::Read);
        }
        Ok(())
    })?;
    let total = range.ok_or(Error::Read)?;
    let expected = end.min(total - 1) - start + 1;
    if length.is_some_and(|n| n != expected)
        || copy_body(input, destination, expected as usize)? != 0
    {
        return Err(Error::Read.into());
    }
    Ok(total)
}

// Return the unused byte allowance so a range can require an exact match.
fn copy_body(
    input: &mut impl BufRead,
    destination: &mut impl Write,
    mut remaining: usize,
) -> Result<usize, DownloadError> {
    loop {
        let bytes = input.fill_buf().map_err(|_| Error::Read)?;
        if bytes.is_empty() {
            break;
        }
        let count = bytes.len();
        remaining = remaining.checked_sub(count).ok_or(Error::TooLarge)?;
        destination
            .write_all(bytes)
            .map_err(|_| DownloadError::Storage)?;
        input.consume(count);
    }
    Ok(remaining)
}

fn transfer<T, E: From<Error>>(
    config: &str,
    options: &[&str],
    output: Output,
    limit: usize,
    receive: impl FnOnce(ChildStdout, usize) -> Result<T, E>,
) -> Result<T, E> {
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let root = std::env::var_os("SystemRoot").ok_or(Error::SystemDirectory)?;
        let mut command = Command::new(std::path::PathBuf::from(root).join("System32/curl.exe"));
        command.creation_flags(0x08000000);
        command
    };
    #[cfg(not(windows))]
    let mut command = Command::new("curl");

    // --disable must be first to ignore any local curlrc.
    command
        .args(["--disable", "--silent", "--globoff"])
        .args(options)
        .args(["--no-location", "--max-filesize", &limit.to_string()]);
    let stdout_limit = match output {
        Output::HeadersAndBody => {
            command.arg("--include");
            limit
        }
        Output::BodyAndStatus => {
            command.args(["--write-out", "\n%{http_code}"]);
            limit + 4
        }
    };
    let mut child = command
        .args(["--config", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Error::Start)?;
    let result: Result<T, E> = (|| {
        child
            .stdin
            .take()
            .ok_or(Error::Write)?
            .write_all(config.as_bytes())
            .map_err(|_| Error::Write)?;
        let value = receive(child.stdout.take().ok_or(Error::Read)?, stdout_limit)?;
        let status = child.wait().map_err(|_| Error::Wait)?;
        if !status.success() {
            return Err(Error::Exit(status.code()).into());
        }
        Ok(value)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
    };

    fn fixture(response: &'static [u8]) -> (String, std::thread::JoinHandle<()>) {
        fixture_with_range(response, None)
    }

    fn fixture_with_range(
        response: &'static [u8],
        range: Option<&'static str>,
    ) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let reader = BufReader::new(&mut client);
            let mut found = None;
            for line in reader.lines() {
                let line = line.unwrap();
                if line.is_empty() {
                    break;
                }
                if let Some(value) = line.strip_prefix("Range: bytes=") {
                    found = Some(value.to_string());
                }
            }
            assert_eq!(found.as_deref(), range);
            client.write_all(response).unwrap();
        });
        (format!("url = {}\n", quote(&url)), server)
    }

    fn reply(response: &'static [u8], limit: usize) -> Result<Vec<u8>, Error> {
        let (config, server) = fixture(response);
        let result = request(
            &config,
            &["--proto", "=http", "--noproxy", "*", "--max-time", "3"],
            Output::BodyAndStatus,
            limit,
        );
        server.join().unwrap();
        result
    }

    #[test]
    fn streams_exact_binary_body_and_rejects_partial_transfers() {
        let opts = ["--proto", "=http", "--noproxy", "*", "--max-time", "3"];
        let (config, server) = fixture(
            b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n\0\xff\n200",
        );
        let mut bytes = Vec::new();
        download_to(&config, &opts, 6, &mut bytes).unwrap();
        server.join().unwrap();
        assert_eq!(bytes, b"\0\xff\n200");
        let (config, server) =
            fixture(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\nabc");
        assert!(download_to(&config, &opts, 10, &mut Vec::new()).is_err());
        server.join().unwrap();
    }

    #[test]
    fn ranges_request_inclusive_bytes_and_allow_a_short_final_response() {
        let opts = ["--proto", "=http", "--noproxy", "*", "--max-time", "3"];
        let (config, server) = fixture_with_range(
            b"HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 3-5/8\r\n\r\nabc",
            Some("3-5"),
        );
        let mut bytes = Vec::new();
        assert_eq!(
            download_range(&config, &opts, 3, 5, 8, &mut bytes).unwrap(),
            8
        );
        server.join().unwrap();
        let (config, server) = fixture_with_range(
            b"HTTP/1.1 206 Partial Content\r\ncontent-range: bytes 6-7/8\r\nConnection: close\r\n\r\n\0\xff",
            Some("6-9"),
        );
        assert_eq!(
            download_range(&config, &opts, 6, 9, 8, &mut bytes).unwrap(),
            8
        );
        server.join().unwrap();
        assert_eq!(bytes, b"abc\0\xff");
    }

    #[test]
    fn ignores_informational_headers_and_rejects_non_range_status_before_writing() {
        let response = b"HTTP/1.1 103 Early Hints\r\nContent-Range: bytes 1-2/3\r\n\r\nHTTP/2 206\r\nCONTENT-RANGE: bytes 0-1/3\r\n\r\nab";
        let mut out = Vec::new();
        let mut reader = BufReader::with_capacity(2, &response[..]);
        assert_eq!(copy_range(&mut reader, &mut out, 0, 1, 3).unwrap(), 3);
        assert_eq!(out, b"ab");
        for code in [200, 204, 301, 302, 307, 403, 412, 416, 429, 503] {
            let response = format!("HTTP/2 {code}\r\n\r\nerror");
            assert!(matches!(
                copy_range(&mut response.as_bytes(), &mut out, 0, 1, 3),
                Err(DownloadError::Http(status)) if status == code
            ));
            assert_eq!(out, b"ab");
        }
        // The ignored Range response exceeds the per-request curl limit.
        let opts = ["--proto", "=http", "--noproxy", "*", "--max-time", "3"];
        let (config, server) = fixture_with_range(
            b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nabcdef",
            Some("0-1"),
        );
        assert!(matches!(
            download_range(&config, &opts, 0, 1, 6, &mut out),
            Err(DownloadError::Http(200))
        ));
        server.join().unwrap();
        assert_eq!(out, b"ab");
    }

    #[test]
    fn rejects_missing_or_inconsistent_range_metadata_before_writing() {
        for headers in [
            "Content-Length: 3",
            "Content-Range: items 2-4/7",
            "Content-Range: bytes 2-4/*",
            "Content-Range: bytes 2-4/+7",
            "Content-Range: bytes 2-4/0",
            "Content-Range: bytes 2-4/4",
            "Content-Range: bytes 1-4/7",
            "Content-Range: bytes 2-3/7",
            "Content-Range: bytes 2-5/7",
            "Content-Range: bytes 2-4/7\r\nContent-Length: 2",
            "Content-Range: bytes 2-4/7\r\nContent-Encoding: gzip",
            "Content-Range: bytes 2-4/7\r\nContent-Range: bytes 2-4/8",
        ] {
            let response = format!("HTTP/2 206\r\n{headers}\r\n\r\nabc");
            let mut out = Vec::new();
            assert!(
                copy_range(&mut response.as_bytes(), &mut out, 2, 4, 8).is_err(),
                "{headers}"
            );
            assert!(out.is_empty());
        }
        let response = b"HTTP/2 206\r\nContent-Range: bytes 2-4/9\r\n\r\nabc";
        let mut out = Vec::new();
        assert!(matches!(
            copy_range(&mut &response[..], &mut out, 2, 4, 8),
            Err(DownloadError::Transport(Error::TooLarge))
        ));
        assert!(out.is_empty());
    }

    #[test]
    fn rejects_both_short_and_overlong_range_bodies_even_without_content_length() {
        for body in ["", "ab", "abcd"] {
            let response = format!("HTTP/2 206\r\nContent-Range: bytes 2-4/8\r\n\r\n{body}");
            let mut reader = BufReader::with_capacity(1, response.as_bytes());
            let mut out = Vec::new();
            assert!(copy_range(&mut reader, &mut out, 2, 4, 8).is_err());
            assert!(out.len() <= 3);
        }
    }

    #[test]
    fn streaming_cap_is_independent_of_curl_and_http_errors_never_reach_disk() {
        let response = b"HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\nHTTP/2 200\r\n\r\n1234567";
        let mut data = Vec::new();
        let mut reader = BufReader::with_capacity(3, &response[..]);
        assert!(matches!(
            copy_response(&mut reader, &mut data, 6),
            Err(DownloadError::Transport(Error::TooLarge))
        ));
        assert!(data.len() <= 6);
        for code in [206, 302, 403, 412, 429] {
            let response = format!("HTTP/2 {code}\r\n\r\nerror");
            let mut output = Vec::new();
            assert!(matches!(
                copy_response(&mut response.as_bytes(), &mut output, 32),
                Err(DownloadError::Http(status)) if status == code
            ));
            assert!(output.is_empty());
        }
    }

    #[test]
    fn preserves_redirect_and_bounds_chunked_output() {
        let redirect = b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        assert_eq!(reply(redirect, 32).unwrap(), b"\n302");
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n10\r\n0123456789abcdef\r\n0\r\n\r\n";
        assert!(matches!(
            reply(chunked, 8),
            Err(Error::TooLarge | Error::Exit(Some(63)))
        ));
    }
}
