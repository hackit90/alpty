//! RFC 1928 CONNECT + RFC 1929 username/password. No local name resolution,
//! BIND, UDP, unauthenticated access or cleartext credential storage.

use std::net::{Ipv4Addr, Ipv6Addr};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use zeroize::Zeroizing;

pub(super) async fn reply(
    socket: &mut (impl AsyncWrite + Unpin),
    status: u8,
) -> std::io::Result<()> {
    // SSH direct-tcpip provides no server-side bound address.
    socket.write_all(&[5, status, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

async fn field(reader: &mut (impl AsyncRead + Unpin)) -> std::io::Result<Zeroizing<Vec<u8>>> {
    let len = reader.read_u8().await? as usize;
    let mut data = Zeroizing::new(vec![0; len]);
    reader.read_exact(&mut data).await?;
    Ok(data)
}

async fn authenticate(
    socket: &mut (impl AsyncRead + AsyncWrite + Unpin),
    secret: &[u8],
) -> std::io::Result<bool> {
    if socket.read_u8().await? != 5 || !field(socket).await?.contains(&2) {
        socket.write_all(&[5, 0xff]).await?;
        return Ok(false);
    }
    socket.write_all(&[5, 2]).await?;
    let version = socket.read_u8().await?;
    let user = field(socket).await?;
    let password = field(socket).await?;
    let mismatch = password
        .iter()
        .zip(secret)
        .fold(0u8, |acc, (a, b)| acc | (a ^ b));
    let allowed = version == 1
        && user.as_slice() == b"alpty"
        && password.len() == secret.len()
        && mismatch == 0;
    socket.write_all(&[1, u8::from(!allowed)]).await?;
    Ok(allowed)
}

pub(super) async fn request(
    socket: &mut (impl AsyncRead + AsyncWrite + Unpin),
    password: &[u8],
) -> std::io::Result<Option<(String, u16)>> {
    if !authenticate(socket, password).await? {
        return Ok(None);
    }
    let mut header = [0; 4];
    socket.read_exact(&mut header).await?;
    if header[..3] != [5, 1, 0] {
        reply(socket, 7).await?;
        return Ok(None);
    }
    let host = match header[3] {
        1 => Ipv4Addr::from(socket.read_u32().await?).to_string(),
        4 => Ipv6Addr::from(socket.read_u128().await?).to_string(),
        3 => {
            let name = field(socket).await?;
            if name.is_empty() || !name.iter().all(u8::is_ascii_graphic) {
                reply(socket, 8).await?;
                return Ok(None);
            }
            String::from_utf8_lossy(&name).into_owned()
        }
        _ => {
            reply(socket, 8).await?;
            return Ok(None);
        }
    };
    let port = socket.read_u16().await?;
    if port == 0 {
        reply(socket, 1).await?;
        return Ok(None);
    }
    Ok(Some((host, port)))
}
