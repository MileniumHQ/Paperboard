#!/bin/busybox sh
# The first program of the small Linux. It's sent to the kernel by run.rs, which hears of it on hvc2.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
/bin/busybox mkdir -p /usr/sbin /usr/bin /files /own /top /root /mnt
/bin/busybox --install -s
mount -t proc proc /proc
mount -t sysfs sys /sys
mount -t devtmpfs dev /dev
mkdir -p /dev/shm /dev/pts
mount -t tmpfs shm /dev/shm
mount -t devpts pts /dev/pts
# These forget how they're set once nobody has them open
exec 3<> /dev/hvc1 4<> /dev/hvc2
stty raw -echo <&3
stty raw -echo <&4

fail() {
    echo "failed $*" > /dev/hvc2
    sync
    poweroff -f
}

modprobe -a virtio_net virtiofs af_packet loop squashfs overlay || fail "modules"
mount -t virtiofs -o ro files /files || fail "files"
mount -t virtiofs own /own || fail "own"

# Programs for Intel run through the translation that macOS has
if [ "$(uname -m)" = aarch64 ]; then
    mkdir -p /rosetta
    mount -t virtiofs rosetta /rosetta || fail "rosetta"
    mount -o loop,ro /files/modules /mnt && insmod /mnt/modules/*/kernel/fs/binfmt_misc.ko || fail "binfmt_misc"
    umount /mnt
    mount -t binfmt_misc binfmt /proc/sys/fs/binfmt_misc
    echo ':rosetta:M::\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x3e\x00:\xff\xff\xff\xff\xff\xfe\xfe\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/rosetta/rosetta:OCF' > /proc/sys/fs/binfmt_misc/register || fail "translation"
fi

# Debian, with what changes in it only in memory
mount -t tmpfs top /top
mkdir -p /top/new /top/work
mount -t overlay -o lowerdir=/files/root,upperdir=/top/new,workdir=/top/work overlay /root || fail "root"
for own in proc sys dev; do mount --rbind /$own /root/$own; done
mount -t tmpfs -o mode=1777 tmp /root/tmp
mkdir -p /root/run/paperboard
cp /own/start /root/run/paperboard/start
cp /own/curl.so /root/usr/lib/x86_64-linux-gnu/libcurl-gnutls.so.4
# Where programs look for them, each in a place of its own
mkdir -p /root/etc/ssl/certs /root/usr/lib/ssl /root/etc/pki/tls/certs
for own in /etc/ssl/certs/ca-certificates.crt /etc/ssl/cert.pem /usr/lib/ssl/cert.pem /etc/pki/tls/certs/ca-bundle.crt; do
    cp /own/trusted.pem "/root$own"
done
if [ -d /rosetta ]; then
    cp /own/low.so /root/run/paperboard/low.so
    echo /run/paperboard/low.so > /root/etc/ld.so.preload
fi
chown -R 1000:1000 /root/run/paperboard
while IFS="$(printf '\t')" read -r tag path; do
    mkdir -p "/root$path"
    mount -t virtiofs "$tag" "/root$path" || fail "$path"
done < /own/shares

ip link set lo up
ip link set eth0 up
cat > /bin/leased <<'END'
#!/bin/sh
[ "$1" = bound ] || [ "$1" = renew ] || exit 0
ip addr replace "$ip/$mask" dev eth0
ip route replace default via "$router"
for own in $dns; do echo "nameserver $own"; done > /root/etc/resolv.conf
[ "$1" = bound ] && echo "at $ip" > /dev/hvc2
END
chmod +x /bin/leased
udhcpc -i eth0 -s /bin/leased -t 10 -T 1 -n > /dev/null 2>&1 || fail "network"

# The program has pipes, or a terminal at the end of them, as it does under Paperboard on Linux
mkfifo -m 666 /in /out
# Not cat, which holds on to the pipe while it waits, so that the program could never let go of it
tee /in < /dev/hvc1 > /dev/null &
cat /out > /dev/hvc1 &
prints=$!
set -- /bin/sh /run/paperboard/start
# Some print only now and then, and read nothing, when they aren't in a terminal
if [ -f /own/terminal ]; then
    read -r columns rows < /own/terminal
    set -- /usr/bin/script -qe -E always -c "stty cols $columns rows $rows; exec $*" /dev/null
fi
chroot /root /usr/bin/setpriv --reuid=1000 --regid=1000 --clear-groups "$@" < /in > /out 2>&1 &
runs=$!
while read -r signal; do kill "-$signal" "$runs"; done < /dev/hvc2 &
wait "$runs"
code=$?
wait "$prints"
sync
echo "ended $code" > /dev/hvc2
poweroff -f
