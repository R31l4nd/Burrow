# A throwaway virtual machine for the fresh-install test: QEMU with KVM, in
# a container so nothing is installed on this machine.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# Which of Burrow's images this is: an untagged one left behind by a build is found by it (scripts/gate.sh, leftovers).
LABEL burrow.image="vm"
RUN apt-get update \
 && apt-get install -y --no-install-recommends qemu-system-x86 qemu-utils genisoimage openssh-client curl ca-certificates python3 \
 && rm -rf /var/lib/apt/lists/*
