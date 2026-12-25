#!/bin/bash
# Of the deb and the rpm. rpm runs it once more at the very end of an upgrade, as v0.4 deletes the link after that.
if type update-alternatives >/dev/null 2>&1; then
    # A link from before that wasn't one of update-alternatives
    if [ -L /usr/bin/paperboard ] && [ "$(readlink /usr/bin/paperboard)" != /etc/alternatives/paperboard ]; then
        rm -f /usr/bin/paperboard
    fi
    update-alternatives --install /usr/bin/paperboard paperboard /opt/Paperboard/paperboard 100 || ln -sf /opt/Paperboard/paperboard /usr/bin/paperboard
else
    ln -sf /opt/Paperboard/paperboard /usr/bin/paperboard
fi

# What Electron's sandbox needed until v0.5
rm -f /etc/apparmor.d/paperboard

if type update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications || true
fi
exit 0
