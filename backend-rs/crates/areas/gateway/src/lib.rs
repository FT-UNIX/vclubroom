//! The realtime gateway (#598 F5, ARCHITECTURE.md §8 and §15): `/ws`, STOMP 1.2 over WebSocket as Java's Spring broker
//! speaks it, in the `gateway` role. It accepts a socket on whoami's verdict, lets it subscribe where Java's rules
//! allow, and hands it the pushes both backends publish on Redis's realtime channel, re-checking access as Java does.
//! Push-only: a client SEND is refused, as in Java.
//!
//! - [`access`]: the handshake's verdict and the subscribe rules.
//! - [`stomp`]: frames and heart-beats.
//! - [`destinations`]: what may be subscribed to, and the handshake's Origin rule.
//! - [`wire`]: the pushes on the channel.
//! - [`registry`]: this process's sockets and subscriptions, with the caps.
//! - [`server`]: the handshake, the sockets' tasks, the fan-out and the session sweep.

pub mod access;
pub mod destinations;
pub mod registry;
pub mod server;
pub mod stomp;
pub mod wire;
