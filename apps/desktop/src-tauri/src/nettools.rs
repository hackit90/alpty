//! Network diagnostic tools: ping (TCP), DNS lookup, port-scan, traceroute, whois, netstat.
//!
//! TCP-Ping reports connection times, not ICMP responses.

use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use crate::remote::host_name;
use hickory_resolver::proto::rr::{Name, RecordType};
use hickory_resolver::Resolver;
use serde::{Deserialize, Serialize};

// ─────────────────────────────────────────────────────────────────────────────
// TCP Ping
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TcpPingResult {
    pub host: String,
    pub port: u16,
    pub attempts: Vec<Option<u64>>, // round-trip ms, None = timeout
    pub avg_ms: Option<f64>,
    pub success_count: usize,
}

/// Connect-based TCP ping. Attempts are synchronous (blocking) — call from spawn_blocking.
pub fn tcp_ping_sync(host: &str, port: u16, attempts: usize, timeout_ms: u64) -> TcpPingResult {
    let addr = (host, port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut a| a.next());
    let mut rtt_list: Vec<Option<u64>> = Vec::with_capacity(attempts);

    for attempt in 0..attempts {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
        let rtt = if let Some(addr) = addr {
            let t0 = Instant::now();
            let result = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms));
            if result.is_ok() {
                Some(t0.elapsed().as_millis() as u64)
            } else {
                None
            }
        } else {
            None
        };

        rtt_list.push(rtt);
    }

    let success_count = rtt_list.iter().filter(|r| r.is_some()).count();
    let avg_ms = if success_count > 0 {
        let sum: u64 = rtt_list.iter().filter_map(|r| *r).sum();
        Some(sum as f64 / success_count as f64)
    } else {
        None
    };

    TcpPingResult {
        host: host.to_string(),
        port,
        attempts: rtt_list,
        avg_ms,
        success_count,
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Port Scanner
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortScanResult {
    pub host: String,
    pub open_ports: Vec<u16>,
    pub scanned: usize,
}

/// Parse a port spec like "22,80,443,8000-9000" into a sorted list of ports.
pub fn parse_port_spec(spec: &str) -> Vec<u16> {
    let mut ports: Vec<u16> = Vec::new();
    for part in spec.split(',') {
        let part = part.trim();
        if let Some((a, b)) = part.split_once('-') {
            let lo: u16 = a.trim().parse().unwrap_or(0);
            let hi: u16 = b.trim().parse().unwrap_or(0);
            if lo <= hi && lo > 0 {
                for p in lo..=hi {
                    ports.push(p);
                }
            }
        } else if let Ok(p) = part.parse::<u16>() {
            if p > 0 {
                ports.push(p);
            }
        }
    }
    ports.sort_unstable();
    ports.dedup();
    ports
}

/// Scan ports synchronously.  For async use, call from spawn_blocking.
pub fn port_scan_sync(
    host: &str,
    ports: &[u16],
    timeout_ms: u64,
    _concurrency: usize,
) -> PortScanResult {
    let mut open_ports = Vec::new();

    for &port in ports {
        let addr_str = format!("{host}:{port}");
        let addr: Option<SocketAddr> = addr_str.to_socket_addrs().ok().and_then(|mut a| a.next());

        if let Some(addr) = addr {
            if TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok() {
                open_ports.push(port);
            }
        }
    }

    PortScanResult {
        host: host.to_string(),
        open_ports,
        scanned: ports.len(),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// DNS Lookup
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsRecord {
    pub record_type: String,
    pub value: String,
    pub ttl: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsLookupResult {
    pub host: String,
    pub record_type: String,
    pub records: Vec<DnsRecord>,
}

pub async fn dns_lookup(host: &str, record_type: &str) -> Result<DnsLookupResult, String> {
    let host = host_name(host, 53)?;
    let resolver = Resolver::builder_tokio()
        .map_err(|e| format!("DNS-Resolver nicht verfügbar: {e}"))?
        .build()
        .map_err(|e| format!("Fehler im DNS-Resolver: {e}"))?;

    let rtype = match record_type.to_uppercase().as_str() {
        "A" | "" => RecordType::A,
        "AAAA" => RecordType::AAAA,
        "MX" => RecordType::MX,
        "NS" => RecordType::NS,
        "TXT" => RecordType::TXT,
        "CNAME" => RecordType::CNAME,
        "PTR" => RecordType::PTR,
        "SOA" => RecordType::SOA,
        _ => return Err("Unbekannter DNS-Eintragstyp".into()),
    };

    let query = if rtype == RecordType::PTR {
        host.parse::<IpAddr>()
            .map(|ip| Name::from(ip).to_string())
            .unwrap_or_else(|_| host.to_owned())
    } else {
        host.to_owned()
    };
    let lookup = resolver
        .lookup(query, rtype)
        .await
        .map_err(|e| format!("DNS-Abfrage fehlgeschlagen: {e}"))?;

    let records: Vec<DnsRecord> = lookup
        .answers()
        .iter()
        .map(|r| DnsRecord {
            record_type: format!("{:?}", r.record_type()),
            value: r.data.to_string(),
            ttl: r.ttl,
        })
        .collect();

    Ok(DnsLookupResult {
        host: host.to_string(),
        record_type: record_type.to_uppercase(),
        records,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Traceroute (macOS: uses system `traceroute` command output parsing)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TracerouteHop {
    pub hop: u8,
    pub host: Option<String>,
    pub ip: Option<String>,
    pub rtt_ms: Option<f64>,
}

/// Run a fixed program directly, with a bounded lifetime and a validated
/// single-host argument. Do not mistake a missing tool or a nonzero exit for
/// a successful query with no results.
async fn system_output(program: &str, args: &[&str], seconds: u64) -> Result<String, String> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(seconds), command.output())
        .await
        .map_err(|_| format!("Zeitüberschreitung bei {program}"))?
        .map_err(|e| format!("„{program}“ konnte nicht gestartet werden: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "{program} fehlgeschlagen ({}) {}",
            output.status,
            err.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn traceroute(host: &str) -> Result<Vec<TracerouteHop>, String> {
    let host = host_name(host, 1)?;
    #[cfg(windows)]
    let text = system_output("tracert", &["-h", "30", "-w", "2000", host], 75).await?;
    #[cfg(not(windows))]
    let text = system_output("traceroute", &["-m", "30", "-w", "2", host], 75).await?;
    Ok(parse_traceroute_output(&text))
}

fn parse_traceroute_output(output: &str) -> Vec<TracerouteHop> {
    // macOS writes the header to stderr. On other platforms it can be the
    // first line of stdout. Only numbered rows are hops.
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let hop = parts.next()?.parse::<u8>().ok()?;
            let fields = parts.collect::<Vec<_>>();
            if fields.is_empty() {
                return None;
            }
            let ip_position = fields.iter().position(|field| {
                field
                    .trim_matches(['(', ')', '[', ']'])
                    .parse::<IpAddr>()
                    .is_ok()
            });
            let ip = ip_position.map(|i| fields[i].trim_matches(['(', ')', '[', ']']).to_owned());
            let host = ip_position
                .and_then(|i| i.checked_sub(1))
                .map(|i| fields[i])
                .filter(|s| *s != "*" && *s != "ms" && s.parse::<IpAddr>().is_err())
                .map(str::to_owned);
            let rtt_ms = fields.windows(2).find_map(|pair| {
                if pair[1] != "ms" {
                    return None;
                }
                pair[0]
                    .trim_start_matches('<')
                    .replace(',', ".")
                    .parse::<f64>()
                    .ok()
                    .filter(|r| r.is_finite() && *r >= 0.0)
            });
            Some(TracerouteHop {
                hop,
                host,
                ip,
                rtt_ms,
            })
        })
        .collect()
}

// ─────────────────────────────────────────────────────────────────────────────
// Whois
// ─────────────────────────────────────────────────────────────────────────────

pub async fn whois_query(query: &str) -> Result<String, String> {
    let query = host_name(query, 43)?;
    system_output("whois", &[query], 25).await
}

// ─────────────────────────────────────────────────────────────────────────────
// Netstat
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetstatEntry {
    pub proto: String,
    pub local_addr: String,
    pub foreign_addr: String,
    pub state: Option<String>,
}

pub async fn netstat_list() -> Result<Vec<NetstatEntry>, String> {
    // Most Linux desktops install iproute2 instead of the old net-tools.
    #[cfg(target_os = "linux")]
    {
        if which::which("ss").is_ok() {
            let text = system_output("ss", &["-H", "-n", "-a", "-t"], 15).await?;
            return Ok(parse_ss_output(&text));
        }
        if which::which("netstat").is_err() {
            return Err(crate::ui_text(
                "Install ss (iproute2) or netstat to list TCP connections.",
                "Installiere ss (iproute2) oder netstat, um TCP-Verbindungen anzuzeigen.",
            )
            .into());
        }
    }
    #[cfg(any(target_os = "macos", windows))]
    let args = ["-an", "-p", "tcp"].as_slice();
    #[cfg(not(any(target_os = "macos", windows)))]
    let args = ["-ant"].as_slice();
    let text = system_output("netstat", args, 15).await?;
    Ok(parse_netstat_output(&text))
}

#[cfg(any(target_os = "linux", test))]
fn parse_ss_output(output: &str) -> Vec<NetstatEntry> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            // With a TCP-only query ss normally omits the Netid column.
            let state = match fields.next()? {
                "tcp" => fields.next()?,
                state => state,
            };
            fields.next()?.parse::<u64>().ok()?; // Recv-Q
            fields.next()?.parse::<u64>().ok()?; // Send-Q
            Some(NetstatEntry {
                proto: "tcp".into(),
                local_addr: fields.next()?.to_owned(),
                foreign_addr: fields.next()?.to_owned(),
                state: Some(state.to_owned()),
            })
        })
        .collect()
}

fn parse_netstat_output(output: &str) -> Vec<NetstatEntry> {
    output
        .lines()
        .filter_map(|line| {
            let fields = line.split_whitespace().collect::<Vec<_>>();
            let proto = *fields.first()?;
            if !proto.to_ascii_lowercase().starts_with("tcp") {
                return None;
            }
            // Windows omits Recv-Q and Send-Q.
            let local = if proto == "TCP" { 1 } else { 3 };
            Some(NetstatEntry {
                proto: proto.to_owned(),
                local_addr: fields.get(local)?.to_string(),
                foreign_addr: fields.get(local + 1)?.to_string(),
                state: fields.get(local + 2).map(|s| s.to_string()),
            })
        })
        .collect()
}

// ─────────────────────────────────────────────────────────────────────────────
// Unit tests
// ─────────────────────────────────────────────────────────────────────────────
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_ss_keeps_ipv6_endpoints_and_skips_incomplete_rows() {
        let rows = parse_ss_output(
            "State Recv-Q Send-Q Local Address:Port Peer Address:Port\n\
             LISTEN 0 128 127.0.0.1:22 0.0.0.0:*\n\
             tcp ESTAB 15 0 [::1]:3389 [::1]:30214\n\
             TIME-WAIT 0 0 127.0.0.1:80\n",
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].state.as_deref(), Some("LISTEN"));
        assert_eq!(rows[0].foreign_addr, "0.0.0.0:*");
        assert_eq!(rows[1].local_addr, "[::1]:3389");
        assert_eq!(rows[1].foreign_addr, "[::1]:30214");
        assert_eq!(rows[1].state.as_deref(), Some("ESTAB"));
    }

    // N1: parse_port_spec single port
    #[test]
    fn n1_parse_port_single() {
        let ports = parse_port_spec("80");
        assert_eq!(ports, vec![80]);
    }

    // N2: parse_port_spec comma-separated list
    #[test]
    fn n2_parse_port_list() {
        let ports = parse_port_spec("22,80,443");
        assert_eq!(ports, vec![22, 80, 443]);
    }

    // N3: parse_port_spec range
    #[test]
    fn n3_parse_port_range() {
        let ports = parse_port_spec("8080-8083");
        assert_eq!(ports, vec![8080, 8081, 8082, 8083]);
    }

    // N4: parse_port_spec mixed, deduped, sorted
    #[test]
    fn n4_parse_port_mixed() {
        let ports = parse_port_spec("443,80,80,8000-8002,22");
        assert_eq!(ports, vec![22, 80, 443, 8000, 8001, 8002]);
    }

    // N5: tcp_ping_sync localhost:any-open-port completes without panic
    #[test]
    fn n5_tcp_ping_localhost() {
        // Port 80 may not be open; we just verify the fn returns without panic
        let result = tcp_ping_sync("127.0.0.1", 65534, 1, 200);
        assert_eq!(result.host, "127.0.0.1");
        assert_eq!(result.attempts.len(), 1);
    }

    #[test]
    fn netstat_malformed_and_platform_formats() {
        let rows = parse_netstat_output(
            "tcp4 0 0 no_remote
tcp6 0 0 ::1.22 *.* LISTEN
TCP 127.0.0.1:22 127.0.0.1:1257 ESTABLISHED
",
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].local_addr, "::1.22");
        assert_eq!(rows[1].foreign_addr, "127.0.0.1:1257");
        assert_eq!(rows[1].state.as_deref(), Some("ESTABLISHED"));
    }

    #[test]
    fn trace_preserves_first_hop_and_timeouts() {
        let rows = parse_traceroute_output(
            "1 gateway (192.0.2.1) 1.254 ms
  2 * * *
3  192.0.2.3  4,8 ms
",
        );
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].host.as_deref(), Some("gateway"));
        assert_eq!(rows[0].ip.as_deref(), Some("192.0.2.1"));
        assert_eq!(rows[1].ip, None);
        assert_eq!(rows[1].rtt_ms, None);
        assert_eq!(rows[2].rtt_ms, Some(4.8));
    }

    #[tokio::test]
    async fn rejects_command_options_before_launch() {
        assert!(traceroute("-w").await.is_err());
        assert!(whois_query("--help").await.is_err());
        assert!(dns_lookup("a b", "A").await.is_err());
    }
}
