import ipaddress
import socket
import urllib.parse


def validate_webhook_url(target_url: str, allow_insecure_http: bool = False) -> str:
    """Validate an outbound webhook URL against HTTPS and SSRF private-network rules."""
    cleaned = str(target_url or "").strip()
    if not cleaned:
        raise ValueError("Webhook URL is required")

    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme not in ("https", "http"):
        raise ValueError(f"Unsupported URL scheme: {parsed.scheme or 'none'}")
    if parsed.scheme == "http" and not allow_insecure_http:
        raise ValueError("Webhook endpoints must use HTTPS")

    hostname = parsed.hostname
    if not hostname:
        raise ValueError("Webhook URL must include a valid hostname")

    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    try:
        addr_info = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve webhook hostname '{hostname}': {exc}") from exc

    if not addr_info:
        raise ValueError(f"No IP addresses resolved for hostname '{hostname}'")

    for _, _, _, _, sockaddr in addr_info:
        ip_str = sockaddr[0]
        ip_obj = ipaddress.ip_address(ip_str)
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or not ip_obj.is_global
        ):
            raise ValueError(f"Webhook destination IP {ip_str} is in a restricted network range")

    return cleaned
