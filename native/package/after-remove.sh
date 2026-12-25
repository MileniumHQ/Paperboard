#!/bin/bash
# An upgrade runs it too, and rpm does that once the new version is there. rpm says 0 when nothing is left, dpkg says "remove".
case "$1" in 0 | remove | purge) ;; *) exit 0 ;; esac

if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove paperboard /opt/Paperboard/paperboard
else
    rm -f /usr/bin/paperboard
fi
