//! One WebSocket per window: `MessagePack` frames carrying RPC calls and topic subscriptions.
//! Text frames with JSON are accepted too, for debugging with a plain WebSocket client.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::JoinHandle;
use tracing::debug;

use crate::api::{ClientFrame, RpcErrorCode, ServerFrame};
use crate::daemon::{Daemon, rpc_error};
use crate::rpc::Request;

/// Outgoing frames buffered per connection before the socket applies backpressure.
const OUTBOX: usize = 256;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Encoding {
    MessagePack,
    Json,
}

fn encode(frame: &ServerFrame, encoding: Encoding) -> Option<Message> {
    match encoding {
        Encoding::MessagePack => rmp_serde::to_vec_named(frame)
            .ok()
            .map(|b| Message::Binary(b.into())),
        Encoding::Json => serde_json::to_string(frame)
            .ok()
            .map(|t| Message::Text(t.into())),
    }
}

/// Serves one connection until it closes.
pub async fn serve_socket(daemon: Arc<Daemon>, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (out_tx, mut out_rx) = mpsc::channel::<(ServerFrame, Encoding)>(OUTBOX);

    let writer = tokio::spawn(async move {
        while let Some((frame, encoding)) = out_rx.recv().await {
            let Some(message) = encode(&frame, encoding) else {
                continue;
            };
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });

    let mut subscriptions: HashMap<String, JoinHandle<()>> = HashMap::new();
    // Per terminal streamed: the offset this window has drawn up to.
    let mut acks: HashMap<String, watch::Sender<u64>> = HashMap::new();
    while let Some(message) = stream.next().await {
        let (frame, encoding) = match message {
            Ok(Message::Binary(bytes)) => (
                rmp_serde::from_slice::<ClientFrame>(&bytes).ok(),
                Encoding::MessagePack,
            ),
            Ok(Message::Text(text)) => (
                serde_json::from_str::<ClientFrame>(&text).ok(),
                Encoding::Json,
            ),
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(Message::Ping(_) | Message::Pong(_)) => continue,
        };
        let Some(frame) = frame else {
            debug!("dropping undecodable frame");
            continue;
        };
        match frame {
            ClientFrame::Rpc { id, method, params } => {
                let daemon = Arc::clone(&daemon);
                let out = out_tx.clone();
                tokio::spawn(async move {
                    let frame = call(&daemon, id, &method, params).await;
                    let _ = out.send((frame, encoding)).await;
                });
            }
            ClientFrame::Sub { topic } => {
                if let Some(old) = subscriptions.remove(&topic) {
                    old.abort();
                }
                let task = if let Some(id) = topic.strip_prefix("pty/") {
                    let (ack, acked) = watch::channel(0);
                    acks.insert(id.to_owned(), ack);
                    tokio::spawn(pty_stream(
                        Arc::clone(&daemon),
                        id.to_owned(),
                        acked,
                        out_tx.clone(),
                        encoding,
                    ))
                } else {
                    tokio::spawn(subscription(
                        Arc::clone(&daemon),
                        topic.clone(),
                        out_tx.clone(),
                        encoding,
                    ))
                };
                subscriptions.insert(topic, task);
            }
            ClientFrame::Pty { id, data } => {
                if let Some(pty) = daemon.ptys.get(&id) {
                    // Writes can block on a full PTY buffer; keep them off the socket loop.
                    tokio::task::spawn_blocking(move || pty.write(&data));
                }
            }
            ClientFrame::Ack { id, end } => {
                if let Some(ack) = acks.get(&id) {
                    ack.send_if_modified(|v| std::mem::replace(v, end.max(*v)) != end.max(*v));
                }
            }
            ClientFrame::Unsub { topic } => {
                if let Some(id) = topic.strip_prefix("pty/") {
                    acks.remove(id);
                }
                if let Some(task) = subscriptions.remove(&topic) {
                    task.abort();
                }
            }
        }
    }
    for (_, task) in subscriptions {
        task.abort();
    }
    drop(out_tx);
    let _ = writer.await;
}

async fn call(
    daemon: &Arc<Daemon>,
    id: u32,
    method: &str,
    params: serde_json::Value,
) -> ServerFrame {
    let params = if params.is_null() {
        serde_json::json!({})
    } else {
        params
    };
    let request: Result<Request, _> =
        serde_json::from_value(serde_json::json!({ "method": method, "params": params }));
    let result = match request {
        Ok(request) => daemon.dispatch(request).await,
        Err(err) => Err(rpc_error(
            RpcErrorCode::BadRequest,
            if crate::rpc::METHODS.contains(&method) {
                format!("bad params for {method}: {err}")
            } else {
                format!("unknown method {method}")
            },
        )),
    };
    match result {
        Ok(value) => ServerFrame::Res {
            id,
            ok: Some(value),
            err: None,
        },
        Err(err) => {
            debug!(method, err = err.message, "rpc failed");
            ServerFrame::Res {
                id,
                ok: None,
                err: Some(err),
            }
        }
    }
}

#[allow(clippy::cast_precision_loss)]
fn seq_value(seq: u64) -> f64 {
    seq as f64
}

/// At most one output frame per display frame; output in between goes out together.
const PTY_BATCH: std::time::Duration = std::time::Duration::from_millis(16);
/// Output sent to a window and not yet drawn there, at most (xterm.js flow control): past it
/// the stream waits for the window's acks. The terminal never waits on a window; a window
/// further behind than the core keeps gets the terminal's state instead of the backlog.
pub const PTY_WINDOW: u64 = 256 * 1024;

/// Streams a terminal: its state first (with `reset`), then on from the last byte sent, with
/// at most [`PTY_WINDOW`] bytes in flight.
async fn pty_stream(
    daemon: Arc<Daemon>,
    id: String,
    mut acked: watch::Receiver<u64>,
    out: mpsc::Sender<(ServerFrame, Encoding)>,
    encoding: Encoding,
) {
    let Some(pty) = daemon.ptys.get(&id) else {
        let _ = out
            .send((
                ServerFrame::Err {
                    topic: format!("pty/{id}"),
                    message: "no such terminal".to_owned(),
                },
                encoding,
            ))
            .await;
        return;
    };
    let mut end = pty.watch_end();
    let mut flight = Flight::default();
    loop {
        // Too much undrawn in the window: wait for its acks.
        while flight.bytes(*acked.borrow_and_update()) > PTY_WINDOW {
            if acked.changed().await.is_err() {
                return;
            }
        }
        end.mark_unchanged();
        let (data, upto, reset) = pty.read_from(flight.sent);
        if reset || !data.is_empty() {
            flight.sent_frame(data.len(), upto, reset);
            let frame = ServerFrame::Pty {
                id: id.clone(),
                data,
                reset,
                end: upto,
            };
            if out.send((frame, encoding)).await.is_err() {
                return;
            }
        }
        let next = tokio::time::Instant::now() + PTY_BATCH;
        if end.changed().await.is_err() {
            return;
        }
        tokio::time::sleep_until(next).await;
    }
}

#[cfg(test)]
mod tests {
    use super::Flight;

    #[test]
    fn flight_counts_what_the_window_has_not_drawn() {
        let mut f = Flight::default();
        f.sent_frame(5_000, 100, true);
        assert_eq!(f.bytes(0), 5_000);
        assert_eq!(f.bytes(100), 0);
        f.sent_frame(50, 150, false);
        assert_eq!(f.bytes(100), 50);
        assert_eq!(f.bytes(120), 30);
        // A newer state replaces what was in flight.
        f.sent_frame(7_000, 900, true);
        assert_eq!(f.bytes(150), 7_000);
        assert_eq!(f.bytes(900), 0);
    }
}

/// What a window has been sent of a terminal and not yet drawn.
#[derive(Default)]
struct Flight {
    /// The output offset sent up to (`None` before the first frame).
    sent: Option<u64>,
    /// The offset of the last state sent, and its size: undrawn until acked.
    state_at: u64,
    state_len: u64,
}

impl Flight {
    fn sent_frame(&mut self, len: usize, upto: u64, reset: bool) {
        if reset {
            self.state_at = upto;
            self.state_len = len as u64;
        }
        self.sent = Some(upto);
    }

    /// Bytes in flight given the window's last ack.
    fn bytes(&self, acked: u64) -> u64 {
        let sent = self.sent.unwrap_or(0);
        let state = if acked < self.state_at {
            self.state_len
        } else {
            0
        };
        sent.saturating_sub(acked.max(self.state_at)) + state
    }
}

/// Sends the topic's snapshot, then every newer state until unsubscribed.
async fn subscription(
    daemon: Arc<Daemon>,
    topic: String,
    out: mpsc::Sender<(ServerFrame, Encoding)>,
    encoding: Encoding,
) {
    let (mut rx, mut seen) = daemon.hub.subscribe(&topic);
    loop {
        let frame = match daemon.snapshot(&topic).await {
            Ok(data) => ServerFrame::Evt {
                topic: topic.clone(),
                seq: seq_value(seen),
                data,
            },
            Err(err) => ServerFrame::Err {
                topic: topic.clone(),
                message: err.message,
            },
        };
        let failed = matches!(frame, ServerFrame::Err { .. });
        if out.send((frame, encoding)).await.is_err() || failed {
            return;
        }
        loop {
            match rx.recv().await {
                Ok(event) if event.seq > seen => {
                    seen = event.seq;
                    let frame = ServerFrame::Evt {
                        topic: topic.clone(),
                        seq: seq_value(event.seq),
                        data: event.data.clone(),
                    };
                    if out.send((frame, encoding)).await.is_err() {
                        return;
                    }
                }
                Ok(_) => {}
                // Fell behind: resend a fresh snapshot.
                Err(broadcast::error::RecvError::Lagged(_)) => break,
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    }
}
