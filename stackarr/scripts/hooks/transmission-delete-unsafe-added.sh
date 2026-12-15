#!/bin/sh
# Transmission uses the same TR_TORRENT_* environment for both callbacks.
export TR_TORRENT_EVENT=added
exec sh "${0%/*}/transmission-delete-unsafe.sh"