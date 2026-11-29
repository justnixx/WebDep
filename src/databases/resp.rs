//! A tiny Redis client (RESP2 over TCP): enough to check a server is ready and to take and
//! restore logical dumps over the network, so no `redis-cli` is needed and remote nodes work too.

use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;

const IO_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Simple(String),
    Error(String),
    Int(i64),
    Bulk(Option<Vec<u8>>),
    Array(Option<Vec<Reply>>),
}

pub struct Client {
    reader: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
}

/// Encodes a command as a RESP array of bulk strings.
pub fn encode(args: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + args.iter().map(|a| a.len() + 16).sum::<usize>());
    out.extend_from_slice(format!("*{}\r\n", args.len()).as_bytes());
    for a in args {
        out.extend_from_slice(format!("${}\r\n", a.len()).as_bytes());
        out.extend_from_slice(a);
        out.extend_from_slice(b"\r\n");
    }
    out
}

impl Client {
    pub async fn connect(host: &str, port: u16, user: &str, pass: &str) -> Result<Client, String> {
        let stream = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect((host, port)))
            .await
            .map_err(|_| format!("Timed out connecting to Redis at {host}:{port}"))?
            .map_err(|e| format!("Couldn't connect to Redis at {host}:{port}: {e}"))?;
        let _ = stream.set_nodelay(true);
        let (r, w) = stream.into_split();
        let mut c = Client { reader: BufReader::new(r), writer: w };
        if user.is_empty() {
            c.cmd(&[b"AUTH", pass.as_bytes()]).await?;
        } else {
            c.cmd(&[b"AUTH", user.as_bytes(), pass.as_bytes()]).await?;
        }
        Ok(c)
    }

    pub async fn send(&mut self, args: &[&[u8]]) -> Result<(), String> {
        let bytes = encode(args);
        tokio::time::timeout(IO_TIMEOUT, self.writer.write_all(&bytes))
            .await
            .map_err(|_| "Timed out sending to Redis".to_string())?
            .map_err(|e| format!("Couldn't send to Redis: {e}"))
    }

    /// Sends several commands in one write.
    pub async fn send_batch(&mut self, commands: &[Vec<Vec<u8>>]) -> Result<(), String> {
        let mut bytes = Vec::new();
        for c in commands {
            let refs: Vec<&[u8]> = c.iter().map(|a| a.as_slice()).collect();
            bytes.extend_from_slice(&encode(&refs));
        }
        tokio::time::timeout(IO_TIMEOUT, self.writer.write_all(&bytes))
            .await
            .map_err(|_| "Timed out sending to Redis".to_string())?
            .map_err(|e| format!("Couldn't send to Redis: {e}"))
    }

    pub async fn read(&mut self) -> Result<Reply, String> {
        tokio::time::timeout(IO_TIMEOUT, read_reply(&mut self.reader))
            .await
            .map_err(|_| "Timed out waiting for Redis".to_string())?
    }

    /// One command and its reply; a Redis error reply becomes `Err`.
    pub async fn cmd(&mut self, args: &[&[u8]]) -> Result<Reply, String> {
        self.send(args).await?;
        match self.read().await? {
            Reply::Error(e) => Err(e),
            other => Ok(other),
        }
    }
}

fn read_reply<'a>(r: &'a mut BufReader<OwnedReadHalf>) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Reply, String>> + Send + 'a>> {
    Box::pin(async move {
        let mut line = Vec::new();
        let n = r.read_until(b'\n', &mut line).await.map_err(|e| format!("Redis connection error: {e}"))?;
        if n == 0 {
            return Err("Redis closed the connection".to_string());
        }
        while line.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
            line.pop();
        }
        if line.is_empty() {
            return Err("Malformed Redis reply".to_string());
        }
        let (kind, body) = (line[0], String::from_utf8_lossy(&line[1..]).to_string());
        match kind {
            b'+' => Ok(Reply::Simple(body)),
            b'-' => Ok(Reply::Error(body)),
            b':' => Ok(Reply::Int(body.parse().map_err(|_| "Malformed Redis integer".to_string())?)),
            b'$' => {
                let len: i64 = body.parse().map_err(|_| "Malformed Redis bulk length".to_string())?;
                if len < 0 {
                    return Ok(Reply::Bulk(None));
                }
                let mut buf = vec![0u8; len as usize + 2];
                r.read_exact(&mut buf).await.map_err(|e| format!("Redis connection error: {e}"))?;
                buf.truncate(len as usize);
                Ok(Reply::Bulk(Some(buf)))
            }
            b'*' => {
                let len: i64 = body.parse().map_err(|_| "Malformed Redis array length".to_string())?;
                if len < 0 {
                    return Ok(Reply::Array(None));
                }
                let mut items = Vec::with_capacity(len as usize);
                for _ in 0..len {
                    items.push(read_reply(r).await?);
                }
                Ok(Reply::Array(Some(items)))
            }
            other => Err(format!("Unexpected Redis reply type '{}'", other as char)),
        }
    })
}

/// True when the server accepts this login and answers PING.
pub async fn ping(host: &str, port: u16, user: &str, pass: &str) -> Result<(), String> {
    let mut c = tokio::time::timeout(Duration::from_secs(5), Client::connect(host, port, user, pass))
        .await
        .map_err(|_| "Timed out".to_string())??;
    match c.cmd(&[b"PING"]).await? {
        Reply::Simple(s) if s == "PONG" => Ok(()),
        other => Err(format!("Unexpected PING reply: {other:?}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_are_encoded_as_bulk_arrays() {
        assert_eq!(encode(&[b"SET", b"k", b"v\r\nx"]), b"*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$4\r\nv\r\nx\r\n".to_vec());
    }
}
