#!/bin/sh
# Lets one MCP reach the internet, but no private address (BE-40). The MCP container uses the network of this container.
# ALLOW holds the approved exceptions, such as "host.docker.internal:3000 10.0.0.5:80".
set -eu

# Everything is closed until all rules are active.
iptables -P INPUT DROP
iptables -P FORWARD DROP
iptables -P OUTPUT DROP
if [ -e /proc/net/if_inet6 ]; then
  ip6tables -P INPUT DROP
  ip6tables -P FORWARD DROP
  ip6tables -P OUTPUT DROP
fi

iptables -A INPUT -i lo -j ACCEPT
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

for address in $ALLOW; do
  host=${address%:*}
  if [ "$host" = host.docker.internal ]; then
    host=$(awk '$2 == "host.docker.internal" && $1 !~ /:/ { print $1; exit }' /etc/hosts)
  fi
  iptables -A OUTPUT -p tcp -d "$host" --dport "${address##*:}" -j ACCEPT
done

# All ranges that are not on the public internet (IANA special-purpose registry).
for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 \
  192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4; do
  iptables -A OUTPUT -d "$range" -j REJECT
done
iptables -P OUTPUT ACCEPT

echo READY
exec sleep infinity
