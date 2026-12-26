//! Has players reach a program in the small Linux at the computer's own address.
use std::{
    collections::HashMap,
    io,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use tokio::{
    io::copy_bidirectional,
    net::{TcpListener, TcpStream, UdpSocket},
    time::timeout,
};

/// Someone that nothing is said to for this long is gone.
const GONE: Duration = Duration::from_secs(300);
/// More than this at once aren't players.
const MOST: usize = 4096;
const LARGEST: usize = 65536;

/// A port of the computer, for both kinds of connections.
pub struct Port {
    number: u16,
    tcp: TcpListener,
    udp: UdpSocket,
}

impl Port {
    /// At all of the computer's addresses, or only at the one that nobody else reaches.
    pub async fn open(number: u16, private: bool) -> io::Result<Self> {
        let at = if private { SocketAddr::from((Ipv4Addr::LOCALHOST, number)) } else { SocketAddr::from((Ipv6Addr::UNSPECIFIED, number)) };
        Ok(Self { number, tcp: TcpListener::bind(at).await?, udp: UdpSocket::bind(at).await? })
    }

    /// Goes on for as long as someone waits for it.
    pub async fn forward(self, to: std::net::IpAddr) {
        let to = SocketAddr::new(to, self.number);
        tokio::join!(connections(self.tcp, to), packets(self.udp, to));
    }
}

async fn connections(from: TcpListener, to: SocketAddr) {
    loop {
        let Ok((mut player, _)) = from.accept().await else {
            // It has as many as the system lets it
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        tokio::spawn(async move {
            // quiet: the program isn't there yet or anymore, which the player sees
            let Ok(mut program) = TcpStream::connect(to).await else { return };
            // quiet: a delay is all it's for
            let _ = (player.set_nodelay(true), program.set_nodelay(true));
            // quiet: one of them has gone
            let _ = copy_bidirectional(&mut player, &mut program).await;
        });
    }
}

type Players = Arc<Mutex<HashMap<SocketAddr, Arc<UdpSocket>>>>;

/// Each player has a socket of their own to the program, so that it tells them apart.
async fn packets(from: UdpSocket, to: SocketAddr) {
    let (from, players) = (Arc::new(from), Players::default());
    let mut packet = vec![0; LARGEST];
    loop {
        // quiet: on Windows, one that's gone is told of here
        let Ok((length, player)) = from.recv_from(&mut packet).await else { continue };
        let known = players.lock().unwrap_or_else(PoisonError::into_inner).get(&player).cloned();
        let own = match known {
            Some(own) => own,
            None => {
                let Ok(own) = arrive(player, to, &from, &players).await else { continue };
                own
            }
        };
        // quiet: packets can be lost
        let _ = own.send(&packet[..length]).await;
    }
}

async fn arrive(player: SocketAddr, to: SocketAddr, from: &Arc<UdpSocket>, players: &Players) -> io::Result<Arc<UdpSocket>> {
    if players.lock().unwrap_or_else(PoisonError::into_inner).len() >= MOST {
        return Err(io::ErrorKind::QuotaExceeded.into());
    }
    let own = Arc::new(UdpSocket::bind("0.0.0.0:0").await?);
    own.connect(to).await?;
    players.lock().unwrap_or_else(PoisonError::into_inner).insert(player, own.clone());
    let (from, players, hears) = (from.clone(), players.clone(), own.clone());
    tokio::spawn(async move {
        let mut packet = vec![0; LARGEST];
        while let Ok(heard) = timeout(GONE, hears.recv(&mut packet)).await {
            // quiet: the program isn't there yet, and packets can be lost
            let Ok(length) = heard else { continue };
            let _ = from.send_to(&packet[..length], player).await;
        }
        players.lock().unwrap_or_else(PoisonError::into_inner).remove(&player);
    });
    Ok(own)
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[tokio::test]
    async fn players_reach_the_program_and_are_told_apart() {
        // The program is at another address of this computer, with the same port
        let program = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = program.local_addr().unwrap();
        let talks = UdpSocket::bind(to).await.unwrap();
        let (tcp, udp) = (TcpListener::bind("127.0.0.1:0").await.unwrap(), UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let (web, game) = (tcp.local_addr().unwrap(), udp.local_addr().unwrap());
        tokio::spawn(connections(tcp, to));
        tokio::spawn(packets(udp, to));

        let mut player = TcpStream::connect(web).await.unwrap();
        player.write_all(b"hello").await.unwrap();
        let (mut heard, mut said) = (program.accept().await.unwrap().0, [0; 5]);
        heard.read_exact(&mut said).await.unwrap();
        heard.write_all(&said).await.unwrap();
        drop(heard);
        let mut back = Vec::new();
        player.read_to_end(&mut back).await.unwrap();
        assert_eq!((&said, back.as_slice()), (b"hello", b"hello".as_slice()));

        let (one, two) = (UdpSocket::bind("127.0.0.1:0").await.unwrap(), UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let mut packet = [0; 16];
        let mut from = Vec::new();
        for (player, words) in [(&one, "one"), (&two, "two"), (&one, "one")] {
            player.send_to(words.as_bytes(), game).await.unwrap();
            let (length, own) = talks.recv_from(&mut packet).await.unwrap();
            talks.send_to(&packet[..length], own).await.unwrap();
            let (length, _) = player.recv_from(&mut packet).await.unwrap();
            assert_eq!(&packet[..length], words.as_bytes());
            from.push(own);
        }
        assert!(from[0] == from[2] && from[0] != from[1]);
    }
}
