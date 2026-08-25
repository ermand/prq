# Board Pulse Summary

**Date** 2026-08-25
**Status** approved
**Destination** the default Board keeps its full inventory and incorporates Pulse’s since-sync change overview as a compact disclosure.

## Decision

The Board remains the authoritative inventory: filters, grouping, keyboard selection, detail drawer, and sync keep their current behavior. A collapsed, full-width `Since last sync` disclosure sits below the Board toolbar.

Its trigger reports the number of current pull requests that changed since the last scan, with departures when present. Expanding it shows Pulse’s departure note and the changed pull-request rows: title, repository, number, and existing readiness/verdict/change badges. The disclosure is omitted when the stored diff is empty.

## Data and interaction

The summary derives from the Board’s existing `changes` and `changesByPr` values, not from the filtered inventory. A filter therefore never hides part of the scan-level diff. Disclosure state is local and initially collapsed; a native button exposes `aria-expanded` and `aria-controls`.

## Boundary

Extract only Pulse’s changed/departed presentation into a focused component. The `?variant=C` prototype remains unchanged; this makes the default Board’s new summary independent of prototype retirement and preserves the existing comparison surface.

## Verification

Cover the component’s visible changes and departure text with narrow tests where the existing React test setup permits. Browser verification covers collapsed and expanded states, keyboard activation, no-change omission, clean console, accessibility semantics, and 320px, 768px, 1024px, and 1440px layouts.
