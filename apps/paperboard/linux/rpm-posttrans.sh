#!/bin/bash
# TODO(remove after v0.6): an upgrade from v0.4 runs v0.4's after-remove last,
# which deletes /usr/bin/paperboard (see rpm-after-remove.sh). This runs after
# it, at the very end of the upgrade, and puts the link back.
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --install '/usr/bin/paperboard' 'paperboard' '/opt/Paperboard/paperboard' 100 || ln -sf '/opt/Paperboard/paperboard' '/usr/bin/paperboard'
else
    ln -sf '/opt/Paperboard/paperboard' '/usr/bin/paperboard'
fi
