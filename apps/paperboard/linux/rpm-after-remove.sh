#!/bin/bash
# electron-builder's after-remove (templates/linux/after-remove.tpl), run only
# when the app is removed. rpm runs it with "1" on an upgrade too, after the
# new version's after-install: unguarded, it deleted the new version's
# /usr/bin link and AppArmor profile.
[ "$1" = 0 ] || exit 0

if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  # unloaded before it's deleted, so the policy isn't enforced until a reboot; not in a chroot
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
