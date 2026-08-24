/**
 * Returns whether a value is a public HTTPS URL suitable for an MCP request.
 *
 * This intentionally validates literal IP addresses only. Hostnames are not
 * resolved here, so callers still need DNS-rebinding protections if MCP URLs
 * become trusted across security boundaries.
 */
export function isSafeMcpUrl(value: string): boolean {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") {
    return false;
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return false;
  }

  const ipv4 = parseIpv4Address(hostname);
  if (ipv4 !== null) {
    return !isPrivateIpv4Address(ipv4);
  }

  if (/^[\d.]+$/.test(hostname)) {
    return false;
  }

  const ipv6 = parseIpv6Address(hostname);
  if (ipv6 !== null) {
    return !isPrivateIpv6Address(ipv6);
  }

  return !hostname.includes(":");
}

type Ipv4Address = [number, number, number, number];

function parseIpv4Address(hostname: string): Ipv4Address | null {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) {
    return null;
  }

  const octets = parts.map(Number);
  if (!octets.every((octet) => octet <= 255)) {
    return null;
  }

  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isPrivateIpv4Address([first, second]: Ipv4Address): boolean {
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

function parseIpv6Address(hostname: string): number[] | null {
  const address = hostname.replace(/^\[|\]$/g, "");
  if (!address.includes(":")) {
    return null;
  }

  const sections = address.split("::");
  if (sections.length > 2) {
    return null;
  }

  const head = sections[0] ? sections[0].split(":") : [];
  const tail = sections.length === 2 && sections[1] ? sections[1].split(":") : [];
  const groups = [...head, ...tail];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) {
    return null;
  }

  if ((sections.length === 1 && groups.length !== 8) || (sections.length === 2 && groups.length >= 8)) {
    return null;
  }

  const missingGroups = 8 - groups.length;
  const values = groups.map((group) => Number.parseInt(group, 16));
  return sections.length === 2
    ? [...values.slice(0, head.length), ...Array(missingGroups).fill(0), ...values.slice(head.length)]
    : values;
}

function isPrivateIpv6Address(groups: number[]): boolean {
  // parseIpv6Address guarantees exactly 8 groups; belt-and-suspenders:
  if (groups.length !== 8) return true;

  const isUnspecified = groups.every((group) => group === 0);
  const isLoopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  const isUniqueLocal = (groups[0]! & 0xfe00) === 0xfc00;
  const isLinkLocal = (groups[0]! & 0xffc0) === 0xfe80;
  const isIpv4Mapped =
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff;
  const seventh = groups[6]!;
  const eighth = groups[7]!;
  const mappedIpv4: Ipv4Address = [seventh >> 8, seventh & 0xff, eighth >> 8, eighth & 0xff];

  return (
    isUnspecified ||
    isLoopback ||
    isUniqueLocal ||
    isLinkLocal ||
    (isIpv4Mapped && isPrivateIpv4Address(mappedIpv4))
  );
}
