import ipaddress
import socket
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

_METADATA_HOSTNAMES = frozenset({
    'metadata.google.internal',
    'metadata',
})


class UnsafeUrlError(ValueError):
    pass


def _parse_literal_ip(host):
    candidate = host
    if candidate.startswith('[') and candidate.endswith(']'):
        candidate = candidate[1:-1]
    try:
        return ipaddress.ip_address(candidate)
    except ValueError:
        return None


def _proxy_in_effect(scheme, host):
    try:
        proxies = getproxies()
    except Exception:
        return False
    if not proxies.get(scheme):
        return False
    try:
        if proxy_bypass(host):
            return False
    except Exception:
        pass
    return True


def _addr_forbidden(ip, *, allow_loopback, allow_private):
    if ip.is_multicast:
        return "a multicast address"
    if ip.is_unspecified:
        return "the unspecified address"
    if ip.is_reserved:
        return "a reserved address"
    if ip.is_link_local:
        return "a link-local address (cloud metadata range)"
    if ip.is_loopback and not allow_loopback:
        return "a loopback address"
    if ip.is_private and not ip.is_loopback and not allow_private:
        return "a private (internal network) address"
    return ''


def assert_safe_url(url, *, allow_loopback=False, allow_private=False):
    if not url or not isinstance(url, str):
        raise UnsafeUrlError("A URL is required.")
    parsed = urlsplit(url.strip())
    if parsed.scheme not in ('http', 'https'):
        raise UnsafeUrlError(
            "URL scheme %r is not allowed; only http and https may be "
            "fetched by the server." % (parsed.scheme or '',))
    host = parsed.hostname
    if not host:
        raise UnsafeUrlError("URL has no host.")
    if host.lower() in _METADATA_HOSTNAMES:
        raise UnsafeUrlError(
            "URL host %r targets the cloud metadata service." % host)

    literal_ip = _parse_literal_ip(host)
    if literal_ip is not None:
        if literal_ip.version == 6 and literal_ip.ipv4_mapped:
            literal_ip = literal_ip.ipv4_mapped
        reason = _addr_forbidden(
            literal_ip, allow_loopback=allow_loopback,
            allow_private=allow_private)
        if reason:
            raise UnsafeUrlError(
                "URL host %r is %s, which the server refuses to fetch."
                % (host, reason))
        return parsed

    try:
        infos = socket.getaddrinfo(host, parsed.port or None,
                                   proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        if _proxy_in_effect(parsed.scheme, host):
            return parsed
        raise UnsafeUrlError(
            "URL host %r could not be resolved: %s" % (host, exc)) from exc

    seen = set()
    for info in infos:
        addr = info[4][0]
        if addr in seen:
            continue
        seen.add(addr)
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            raise UnsafeUrlError(
                "URL host %r resolved to an unparseable address %r."
                % (host, addr))
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        reason = _addr_forbidden(
            ip, allow_loopback=allow_loopback, allow_private=allow_private)
        if reason:
            raise UnsafeUrlError(
                "URL host %r resolves to %s (%s), which the server refuses "
                "to fetch." % (host, addr, reason))
    return parsed
