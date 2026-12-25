//! Selects a usable private LAN or Tailscale IPv4 address while ignoring virtual bridges and VPN tunnels.
use std::net::Ipv4Addr;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AddressKind {
    Lan,
    Tailscale,
}

pub(super) fn address() -> crate::Result<Ipv4Addr> {
    let interfaces = if_addrs::get_if_addrs()?;
    select(interfaces.iter().filter_map(|i| {
        let std::net::IpAddr::V4(ip) = i.ip() else {
            return None;
        };
        usable_interface(i.is_oper_up(), i.is_p2p(), ip).then_some((i.name.as_str(), ip))
    }))
    .ok_or_else(|| {
        crate::Error::Config(
            "LAN pairing requires an active private or Tailscale IPv4 interface".into(),
        )
    })
}

/// Classifies an IPv4 address as direct private LAN or Tailscale (`100.64.0.0/10` CGNAT),
/// rejecting loopback, link-local (`169.254.0.0/16`), benchmark/fake-IP (`198.18.0.0/15`),
/// and public or special-purpose ranges.
pub(super) fn classify(ip: Ipv4Addr) -> Option<AddressKind> {
    if ip.is_loopback()
        || ip.is_link_local()
        || is_benchmark(ip)
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
    {
        return None;
    }
    if is_tailscale(ip) {
        Some(AddressKind::Tailscale)
    } else if ip.is_private() {
        Some(AddressKind::Lan)
    } else {
        None
    }
}

fn is_tailscale(ip: Ipv4Addr) -> bool {
    // Tailscale assigns node addresses from RFC 6598 CGNAT (100.64.0.0/10).
    let [a, b, ..] = ip.octets();
    a == 100 && (b & 0xc0) == 64
}

fn is_benchmark(ip: Ipv4Addr) -> bool {
    // RFC 2544 benchmarking space (198.18.0.0/15) is commonly claimed by fake-IP VPN proxies.
    let [a, b, ..] = ip.octets();
    a == 198 && (b & 0xfe) == 18
}

fn usable_interface(oper_up: bool, p2p: bool, ip: Ipv4Addr) -> bool {
    if !oper_up {
        return false;
    }
    // Point-to-point TUN interfaces carry Tailscale as well as corporate VPNs;
    // allow p2p only when the address falls in Tailscale's CGNAT range.
    if p2p && classify(ip) != Some(AddressKind::Tailscale) {
        return false;
    }
    true
}

fn is_virtual_bridge(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "docker",
        "podman",
        "nerdctl",
        "br-",
        "bridge",
        "virbr",
        "cni",
        "flannel",
        "veth",
        "cali",
        "lxcbr",
        "lxdbr",
        "incusbr",
        "kube-",
        "vmnet",
        "vboxnet",
        "vethernet",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

fn is_vpn_tunnel(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["utun", "tun", "tap", "wg", "ppp", "ipsec", "tailscale"]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

fn priority(name: &str, kind: AddressKind) -> (u8, u8) {
    match kind {
        AddressKind::Lan => {
            if name == "en0"
                || name == "Wi-Fi"
                || name.starts_with("Wi-Fi ")
                || name == "WLAN"
                || name.starts_with("WLAN ")
                || name.starts_with("wl")
            {
                (0, 0)
            } else if name.starts_with("en")
                || name.starts_with("eth")
                || name.starts_with("Ethernet")
            {
                (1, 0)
            } else {
                (3, 0)
            }
        }
        AddressKind::Tailscale => {
            let lower = name.to_ascii_lowercase();
            if lower.contains("tailscale") {
                (2, 0)
            } else if lower.starts_with("utun") || lower.starts_with("tun") {
                (2, 1)
            } else {
                (2, 2)
            }
        }
    }
}

fn select<'a>(interfaces: impl IntoIterator<Item = (&'a str, Ipv4Addr)>) -> Option<Ipv4Addr> {
    interfaces
        .into_iter()
        .filter_map(|(name, ip)| {
            if is_virtual_bridge(name) {
                return None;
            }
            let kind = classify(ip)?;
            // Reject RFC 1918 private addresses assigned to non-Tailscale VPN tunnels.
            if kind == AddressKind::Lan && is_vpn_tunnel(name) {
                return None;
            }
            Some((priority(name, kind), ip))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, ip)| ip)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_lan_tailscale_and_unusable_ipv4_ranges() {
        for lan in [
            Ipv4Addr::new(10, 0, 0, 1),
            Ipv4Addr::new(10, 255, 255, 254),
            Ipv4Addr::new(172, 16, 0, 1),
            Ipv4Addr::new(172, 31, 255, 254),
            Ipv4Addr::new(192, 168, 0, 1),
            Ipv4Addr::new(192, 168, 1, 42),
        ] {
            assert_eq!(classify(lan), Some(AddressKind::Lan), "{lan}");
        }

        for tailscale in [
            Ipv4Addr::new(100, 64, 0, 0),
            Ipv4Addr::new(100, 64, 0, 1),
            Ipv4Addr::new(100, 100, 100, 100),
            Ipv4Addr::new(100, 127, 255, 255),
        ] {
            assert_eq!(
                classify(tailscale),
                Some(AddressKind::Tailscale),
                "{tailscale}"
            );
        }

        for unusable in [
            // Loopback
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::new(127, 0, 1, 1),
            // Link-local (169.254.0.0/16)
            Ipv4Addr::new(169, 254, 0, 1),
            Ipv4Addr::new(169, 254, 169, 254),
            // Benchmark / fake-IP proxy range (198.18.0.0/15)
            Ipv4Addr::new(198, 18, 0, 0),
            Ipv4Addr::new(198, 18, 0, 1),
            Ipv4Addr::new(198, 19, 255, 255),
            // Just outside Tailscale 100.64.0.0/10
            Ipv4Addr::new(100, 63, 255, 255),
            Ipv4Addr::new(100, 128, 0, 0),
            // Unspecified, broadcast, multicast, public
            Ipv4Addr::UNSPECIFIED,
            Ipv4Addr::BROADCAST,
            Ipv4Addr::new(224, 0, 0, 1),
            Ipv4Addr::new(8, 8, 8, 8),
            Ipv4Addr::new(203, 0, 113, 2),
        ] {
            assert_eq!(classify(unusable), None, "{unusable}");
        }
    }

    #[test]
    fn wifi_takes_priority_over_virtual_and_public_interfaces() {
        let wifi = Ipv4Addr::new(192, 168, 1, 7);
        let vpn = Ipv4Addr::new(10, 0, 0, 1);
        let public = Ipv4Addr::new(203, 0, 113, 2);
        assert_eq!(
            select([("utun4", vpn), ("bridge0", vpn), ("en0", wifi)]),
            Some(wifi)
        );
        assert_eq!(select([("utun4", vpn), ("en0", public)]), None);
    }

    #[test]
    fn filters_out_virtual_container_bridges_loopback_link_local_and_benchmark() {
        assert_eq!(
            select([
                ("lo0", Ipv4Addr::LOCALHOST),
                ("en0", Ipv4Addr::new(169, 254, 10, 20)),
                ("utun3", Ipv4Addr::new(198, 18, 0, 1)),
                ("utun4", Ipv4Addr::new(10, 0, 0, 1)),
                ("tun0", Ipv4Addr::new(10, 8, 0, 2)),
                ("wg0", Ipv4Addr::new(10, 200, 0, 1)),
                ("docker0", Ipv4Addr::new(172, 17, 0, 1)),
                ("br-1234abcd", Ipv4Addr::new(172, 18, 0, 1)),
                ("bridge0", Ipv4Addr::new(192, 168, 2, 1)),
                ("bridge100", Ipv4Addr::new(192, 168, 64, 1)),
                ("virbr0", Ipv4Addr::new(192, 168, 122, 1)),
                ("cni0", Ipv4Addr::new(10, 244, 0, 1)),
                ("flannel.1", Ipv4Addr::new(10, 244, 1, 0)),
                ("veth9a1bc2", Ipv4Addr::new(172, 19, 0, 2)),
                ("podman0", Ipv4Addr::new(10, 88, 0, 1)),
                ("vmnet8", Ipv4Addr::new(192, 168, 100, 1)),
                ("vboxnet0", Ipv4Addr::new(192, 168, 56, 1)),
                ("vEthernet (WSL)", Ipv4Addr::new(172, 25, 0, 1)),
            ]),
            None
        );
    }

    #[test]
    fn selects_tailscale_when_no_physical_lan_exists_even_on_utun() {
        let ts_utun = Ipv4Addr::new(100, 100, 12, 34);
        let ts_linux = Ipv4Addr::new(100, 64, 1, 2);
        let ts_win = Ipv4Addr::new(100, 88, 1, 5);
        assert_eq!(
            select([
                ("docker0", Ipv4Addr::new(172, 17, 0, 1)),
                ("utun3", Ipv4Addr::new(198, 18, 0, 1)),
                ("utun4", Ipv4Addr::new(10, 0, 0, 1)),
                ("utun5", ts_utun),
                ("en0", Ipv4Addr::new(169, 254, 2, 3)),
            ]),
            Some(ts_utun)
        );
        assert_eq!(
            select([("utun5", ts_utun), ("tailscale0", ts_linux)]),
            Some(ts_linux)
        );
        assert_eq!(
            select([
                ("vEthernet (WSL)", Ipv4Addr::new(172, 28, 0, 1)),
                ("Tailscale", ts_win),
            ]),
            Some(ts_win)
        );
    }

    #[test]
    fn prefers_physical_wifi_and_ethernet_over_tailscale_and_fallback_lan() {
        let wifi = Ipv4Addr::new(192, 168, 1, 7);
        let eth = Ipv4Addr::new(192, 168, 1, 8);
        let ts = Ipv4Addr::new(100, 80, 1, 5);
        let other = Ipv4Addr::new(10, 50, 0, 1);
        assert_eq!(
            select([
                ("bond0", other),
                ("tailscale0", ts),
                ("eth0", eth),
                ("wlp2s0", wifi),
            ]),
            Some(wifi)
        );
        assert_eq!(
            select([("bond0", other), ("tailscale0", ts), ("eth0", eth)]),
            Some(eth)
        );
        assert_eq!(select([("bond0", other), ("tailscale0", ts)]), Some(ts));
        assert_eq!(
            select([("docker0", Ipv4Addr::new(172, 17, 0, 1)), ("bond0", other)]),
            Some(other)
        );
    }

    #[test]
    fn p2p_and_oper_up_flags_allow_active_tailscale_but_reject_vpn_and_down_links() {
        let lan = Ipv4Addr::new(192, 168, 1, 7);
        let vpn = Ipv4Addr::new(10, 0, 0, 1);
        let ts = Ipv4Addr::new(100, 100, 12, 34);
        assert!(usable_interface(true, false, lan));
        assert!(!usable_interface(false, false, lan));
        assert!(!usable_interface(true, true, vpn));
        assert!(usable_interface(true, true, ts));
        assert!(!usable_interface(false, true, ts));
    }
}
