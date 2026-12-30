package secrets

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ParseLocalHosts reads a comma-separated list of allowed local host:port entries
// (for example, "127.0.0.1:8317,host.docker.internal:11434").
func ParseLocalHosts(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var out []string
	for part := range strings.SplitSeq(raw, ",") {
		entry := strings.TrimSpace(part)
		if entry == "" {
			continue
		}
		host, port, err := net.SplitHostPort(entry)
		if err != nil || host == "" {
			return nil, fmt.Errorf("LOCAL_HOSTS: %q must be host:port", entry)
		}
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
			return nil, fmt.Errorf("LOCAL_HOSTS: %q has an invalid port", entry)
		}
		norm := canonicalHostPort(host, strconv.Itoa(n))
		if !slices.Contains(out, norm) {
			out = append(out, norm)
		}
	}
	return out, nil
}

func canonicalHostPort(host, port string) string {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		host = ip.Unmap().String()
	}
	return net.JoinHostPort(host, port)
}

func urlHostPort(u *url.URL) string {
	port := u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else if u.Scheme == "http" {
			port = "80"
		}
	} else if n, err := strconv.Atoi(port); err == nil && n >= 1 && n <= 65535 {
		port = strconv.Itoa(n)
	}
	return canonicalHostPort(u.Hostname(), port)
}

func cleanURL(u *url.URL, allowQuery bool) string {
	if allowQuery {
		return u.String()
	}
	cp := *u
	cp.Path = strings.TrimRight(cp.Path, "/")
	if cp.RawPath != "" {
		cp.RawPath = strings.TrimRight(cp.RawPath, "/")
	}
	return cp.String()
}

// ValidateURL checks an address entered in Settings. Public HTTPS addresses are
// allowed; local or plain HTTP addresses are allowed only when their exact host:port
// appears in localHosts. When allowQuery is false (AI providers), query strings are
// rejected.
func ValidateURL(raw string, localHosts []string, allowQuery bool) (cleaned string, local bool, err error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return "", false, errors.New("Enter a valid URL without credentials or fragments.")
	}
	if !allowQuery && (u.RawQuery != "" || u.ForceQuery) {
		return "", false, errors.New("Remove the query string from the API address.")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", false, errors.New("Use an HTTPS address.")
	}
	hp := urlHostPort(u)
	if slices.Contains(localHosts, hp) {
		return cleanURL(u, allowQuery), true, nil
	}
	if u.Scheme != "https" {
		return "", false, localHostError(localHosts)
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || host == "host.docker.internal" {
		return "", false, localHostError(localHosts)
	}
	if ip, err := netip.ParseAddr(host); err == nil && !PublicIP(ip) {
		return "", false, localHostError(localHosts)
	}
	return cleanURL(u, allowQuery), false, nil
}

func localHostError(localHosts []string) error {
	if len(localHosts) == 0 {
		return errors.New("Only public HTTPS addresses are allowed here. Add local hosts to LOCAL_HOSTS on the server.")
	}
	return fmt.Errorf("Local or plain HTTP addresses must be listed in LOCAL_HOSTS (%s).", strings.Join(localHosts, ", "))
}

// SafeDialer returns a DialContext that allows dialing either the exact allowlisted
// host:port in localHosts or resolved public IPs only (preventing DNS-rebinding SSRF).
func SafeDialer(localHosts []string) func(ctx context.Context, network, address string) (net.Conn, error) {
	allowed := slices.Clone(localHosts)
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, errors.New("invalid target address")
		}
		dialer := net.Dialer{Timeout: 10 * time.Second}
		if slices.Contains(allowed, canonicalHostPort(host, port)) {
			return dialer.DialContext(ctx, network, address)
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		var dialErr error
		for _, ip := range ips {
			if !PublicIP(ip) {
				continue
			}
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
			if err == nil {
				return conn, nil
			}
			dialErr = err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if dialErr != nil {
			return nil, dialErr
		}
		return nil, errors.New("address is not a public host or in LOCAL_HOSTS")
	}
}

var (
	publicV6        = netip.MustParsePrefix("2000::/3")
	specialNetworks = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("168.63.129.16/32"), // Azure Wireserver host services
		netip.MustParsePrefix("169.254.0.0/16"),
		netip.MustParsePrefix("192.0.0.0/24"),
		netip.MustParsePrefix("192.0.2.0/24"),
		netip.MustParsePrefix("192.88.99.0/24"),
		netip.MustParsePrefix("198.18.0.0/15"),
		netip.MustParsePrefix("198.51.100.0/24"),
		netip.MustParsePrefix("203.0.113.0/24"),
		netip.MustParsePrefix("240.0.0.0/4"),
		netip.MustParsePrefix("2001::/23"),
		netip.MustParsePrefix("2001:db8::/32"),
		netip.MustParsePrefix("2002::/16"),
		netip.MustParsePrefix("3fff::/20"),
	}
)

// PublicIP reports whether ip is globally routable (not loopback, private, link-local, or special).
func PublicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.Is6() && !publicV6.Contains(ip) {
		return false
	}
	for _, prefix := range specialNetworks {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}
