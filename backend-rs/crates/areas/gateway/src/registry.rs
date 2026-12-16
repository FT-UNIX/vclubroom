//! This process's sockets: whose they are and what they subscribed to, with the caps (#598 F5, an addition to
//! Java, which has none). `T` is what the server keeps per socket (its outbound queue); tests use `()`.

use std::collections::{HashMap, HashSet, VecDeque};

use uuid::Uuid;

/// Sockets one person may have open at once; the next is refused at the handshake.
pub const MAX_SOCKETS_PER_USER: usize = 20;
/// Subscriptions one socket may hold; the next SUBSCRIBE is refused (ERROR, closed) as any refused one.
pub const MAX_SUBSCRIPTIONS: usize = 100;

pub type SocketId = u64;

/// Where one MESSAGE goes: the socket and the client's subscription id for it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Target {
    pub socket: SocketId,
    pub subscription: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Full {
    #[error("too many open sockets for this person")]
    Sockets,
    #[error("too many subscriptions on this socket")]
    Subscriptions,
}

#[derive(Debug)]
pub struct Socket<T> {
    pub user: Uuid,
    /// The session's handle (whoami's `X-Vc-Session-Id`), for the liveness checks.
    pub handle: String,
    /// The client's subscription ids and their destinations, in the order made.
    pub subscriptions: Vec<(String, String)>,
    pub extra: T,
}

#[derive(Debug)]
pub struct Registry<T> {
    next: SocketId,
    sockets: HashMap<SocketId, Socket<T>>,
    by_user: HashMap<Uuid, HashSet<SocketId>>,
}

impl<T> Default for Registry<T> {
    fn default() -> Self {
        Self { next: 1, sockets: HashMap::new(), by_user: HashMap::new() }
    }
}

impl<T> Registry<T> {
    /// A new socket for `user`.
    ///
    /// # Errors
    /// [`Full::Sockets`] when the person has [`MAX_SOCKETS_PER_USER`] open already.
    pub fn open(&mut self, user: Uuid, handle: String, extra: T) -> Result<SocketId, Full> {
        let theirs = self.by_user.entry(user).or_default();
        if theirs.len() >= MAX_SOCKETS_PER_USER {
            return Err(Full::Sockets);
        }
        let id = self.next;
        self.next += 1;
        theirs.insert(id);
        self.sockets.insert(id, Socket { user, handle, subscriptions: Vec::new(), extra });
        Ok(id)
    }

    /// Forgets a socket; answers it, if it was open.
    pub fn close(&mut self, id: SocketId) -> Option<Socket<T>> {
        let socket = self.sockets.remove(&id)?;
        if let Some(theirs) = self.by_user.get_mut(&socket.user) {
            theirs.remove(&id);
            if theirs.is_empty() {
                self.by_user.remove(&socket.user);
            }
        }
        Some(socket)
    }

    #[must_use]
    pub fn get(&self, id: SocketId) -> Option<&Socket<T>> {
        self.sockets.get(&id)
    }

    pub fn get_mut(&mut self, id: SocketId) -> Option<&mut Socket<T>> {
        self.sockets.get_mut(&id)
    }

    /// Records a subscription (an existing id is replaced, as a client re-subscribing).
    ///
    /// # Errors
    /// [`Full::Subscriptions`] past [`MAX_SUBSCRIPTIONS`].
    pub fn subscribe(&mut self, id: SocketId, subscription: &str, destination: &str) -> Result<(), Full> {
        let Some(socket) = self.sockets.get_mut(&id) else { return Ok(()) };
        socket.subscriptions.retain(|(s, _)| s != subscription);
        if socket.subscriptions.len() >= MAX_SUBSCRIPTIONS {
            return Err(Full::Subscriptions);
        }
        socket.subscriptions.push((subscription.to_owned(), destination.to_owned()));
        Ok(())
    }

    pub fn unsubscribe(&mut self, id: SocketId, subscription: &str) {
        if let Some(socket) = self.sockets.get_mut(&id) {
            socket.subscriptions.retain(|(s, _)| s != subscription);
        }
    }

    /// Every subscription to exactly this destination, on any socket.
    #[must_use]
    pub fn on(&self, destination: &str) -> Vec<Target> {
        let mut targets: Vec<Target> = self
            .sockets
            .iter()
            .flat_map(|(&socket, s)| {
                s.subscriptions
                    .iter()
                    .filter(move |(_, d)| d == destination)
                    .map(move |(sub, _)| Target { socket, subscription: sub.clone() })
            })
            .collect();
        targets.sort_by(|a, b| (a.socket, &a.subscription).cmp(&(b.socket, &b.subscription)));
        targets
    }

    /// Every subscription of this person's sockets to exactly this destination (`/user/queue/…`).
    #[must_use]
    pub fn of_user_on(&self, user: Uuid, destination: &str) -> Vec<Target> {
        let mut targets: Vec<Target> = self
            .by_user
            .get(&user)
            .into_iter()
            .flatten()
            .filter_map(|id| self.sockets.get(id).map(|s| (*id, s)))
            .flat_map(|(socket, s)| {
                s.subscriptions
                    .iter()
                    .filter(move |(_, d)| d == destination)
                    .map(move |(sub, _)| Target { socket, subscription: sub.clone() })
            })
            .collect();
        targets.sort_by(|a, b| (a.socket, &a.subscription).cmp(&(b.socket, &b.subscription)));
        targets
    }

    /// The people with a socket subscribed to `topic`, each with one such socket (whose access check stands for
    /// them, as Java's relay keeps one session per user), sorted by person.
    #[must_use]
    pub fn people_on(&self, topic: &str) -> Vec<(Uuid, SocketId)> {
        let mut seen: HashMap<Uuid, SocketId> = HashMap::new();
        for t in self.on(topic) {
            if let Some(s) = self.sockets.get(&t.socket) {
                seen.entry(s.user).or_insert(t.socket);
            }
        }
        let mut people: Vec<_> = seen.into_iter().collect();
        people.sort();
        people
    }

    /// Every open socket with its session handle, for the liveness sweep.
    #[must_use]
    pub fn handles(&self) -> Vec<(SocketId, String)> {
        self.sockets.iter().map(|(&id, s)| (id, s.handle.clone())).collect()
    }

    /// This person's open sockets.
    #[must_use]
    pub fn sockets_of(&self, user: Uuid) -> Vec<SocketId> {
        let mut ids: Vec<_> = self.by_user.get(&user).into_iter().flatten().copied().collect();
        ids.sort_unstable();
        ids
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.sockets.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.sockets.is_empty()
    }
}

/// The envelope ids this process delivered lately (RT-5: an outbox retry doesn't reach a socket twice). Bounded:
/// the oldest is forgotten first.
#[derive(Debug)]
pub struct Seen {
    order: VecDeque<String>,
    ids: HashSet<String>,
    cap: usize,
}

impl Seen {
    #[must_use]
    pub fn new(cap: usize) -> Self {
        Self { order: VecDeque::with_capacity(cap), ids: HashSet::with_capacity(cap), cap: cap.max(1) }
    }

    /// True the first time an id is seen.
    pub fn first(&mut self, id: &str) -> bool {
        if self.ids.contains(id) {
            return false;
        }
        if self.order.len() == self.cap
            && let Some(old) = self.order.pop_front()
        {
            self.ids.remove(&old);
        }
        self.order.push_back(id.to_owned());
        self.ids.insert(id.to_owned());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(socket: SocketId, sub: &str) -> Target {
        Target { socket, subscription: sub.to_owned() }
    }

    #[test]
    fn topics_and_own_queues_find_their_subscriptions() {
        let (ana, bob) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let mut r = Registry::default();
        let a1 = r.open(ana, "h1".into(), ()).unwrap();
        let a2 = r.open(ana, "h1".into(), ()).unwrap();
        let b1 = r.open(bob, "h2".into(), ()).unwrap();
        r.subscribe(a1, "sub-0", "/topic/x").unwrap();
        r.subscribe(a1, "sub-1", "/user/queue/chat").unwrap();
        r.subscribe(a2, "sub-0", "/user/queue/chat").unwrap();
        r.subscribe(b1, "sub-0", "/topic/x").unwrap();
        r.subscribe(b1, "sub-1", "/user/queue/chat").unwrap();
        assert_eq!(r.on("/topic/x"), [t(a1, "sub-0"), t(b1, "sub-0")]);
        assert_eq!(r.of_user_on(ana, "/user/queue/chat"), [t(a1, "sub-1"), t(a2, "sub-0")]);
        assert_eq!(r.people_on("/topic/x"), [(ana, a1), (bob, b1)]);
        r.unsubscribe(a1, "sub-0");
        assert_eq!(r.on("/topic/x"), [t(b1, "sub-0")]);
        assert_eq!(r.people_on("/topic/x"), [(bob, b1)]);
        assert!(r.close(b1).is_some());
        assert_eq!(r.on("/topic/x").len(), 0);
        assert_eq!(r.sockets_of(ana), [a1, a2]);
        assert_eq!(r.sockets_of(bob).len(), 0);
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn a_person_has_twenty_sockets_and_a_socket_a_hundred_subscriptions() {
        let ana = Uuid::from_u128(1);
        let mut r = Registry::default();
        let ids: Vec<_> = (0..MAX_SOCKETS_PER_USER).map(|_| r.open(ana, "h".into(), ()).unwrap()).collect();
        assert_eq!(r.open(ana, "h".into(), ()), Err(Full::Sockets));
        assert!(r.open(Uuid::from_u128(2), "h".into(), ()).is_ok(), "someone else's count is theirs");
        r.close(ids[0]);
        assert!(r.open(ana, "h".into(), ()).is_ok(), "a closed socket frees its place");

        let s = ids[1];
        for i in 0..MAX_SUBSCRIPTIONS {
            r.subscribe(s, &format!("sub-{i}"), "/topic/x").unwrap();
        }
        assert_eq!(r.subscribe(s, "one-more", "/topic/x"), Err(Full::Subscriptions));
        r.subscribe(s, "sub-0", "/topic/y").unwrap(); // re-subscribing an id replaces it
        r.unsubscribe(s, "sub-1");
        r.subscribe(s, "one-more", "/topic/x").unwrap();
    }

    #[test]
    fn an_id_is_delivered_once_and_the_oldest_forgotten_first() {
        let mut seen = Seen::new(2);
        assert!(seen.first("a"));
        assert!(!seen.first("a"));
        assert!(seen.first("b"));
        assert!(seen.first("c")); // forgets a
        assert!(seen.first("a"));
        assert!(!seen.first("c"));
    }
}
