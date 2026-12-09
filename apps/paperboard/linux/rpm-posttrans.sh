#!/bin/bash
# TODO(remove after v0.6): an upgrade from v0.4 runs v0.4's after-remove last,
# which deletes /usr/bin/paperboard and /etc/apparmor.d/paperboard (see
# rpm-after-remove.sh). This runs after it, at the very end of the upgrade, and
# puts both back as electron-builder's after-install made them.
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --install '/usr/bin/paperboard' 'paperboard' '/opt/Paperboard/paperboard' 100 || ln -sf '/opt/Paperboard/paperboard' '/usr/bin/paperboard'
else
    ln -sf '/opt/Paperboard/paperboard' '/usr/bin/paperboard'
fi

# the profile only where AppArmor runs and takes it (Ubuntu 24+), and loaded
# again outside a chroot, so Electron's sandbox works without a reboot
if apparmor_status --enabled > /dev/null 2>&1; then
    APPARMOR_PROFILE_SOURCE='/opt/Paperboard/resources/apparmor-profile'
    APPARMOR_PROFILE_TARGET='/etc/apparmor.d/paperboard'
    if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
        cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"
        if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
            apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
        fi
    fi
fi
exit 0
