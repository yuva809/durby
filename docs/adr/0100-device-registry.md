# ADR 0100: Device registry

- Status: accepted (2026-12-11)
- Builds on: [ADR 0006](0006-authentication.md) (refresh-token families), [ADR 0047](0047-notifications-and-accounts.md)
  (several accounts per browser), ADR 0050 (staff matrix)

## Context

When a phone was lost, nobody could sign out that phone: only change the person's password, which ends their sign-ins
everywhere, or remove the person. Since ADR 0099 the till also keeps data for offline use.

## Decisions

1. **A device is a browser with our cookie**: 32 random bytes, httpOnly, sent to `/api/v1/auth` only, 400 days. The
   database keeps its sha256. It grants nothing. No fingerprinting.
2. **The sign-in remembers its device.** The hash is stored with the refresh-token family and copied at each rotation.
   A family keeps its first device whatever cookie comes later, so deleting the cookie doesn't hide a stolen sign-in.
3. **One row per organization.** No organization learns that a device is used elsewhere.
4. **Signing out ends every family of the device that was ever active in the organization**, so switching
   organizations doesn't keep one alive. Families that never opened it are left alone.
5. **No blocking.** After a sign-out the password is needed anyway, and a blocked device would only delete its cookie.
6. **Recording never blocks a sign-in.** A failure is logged and skipped.
7. **Little personal data**: the last person and time, no history. Forgotten after 90 days without use.
8. **Keys of their own**, `platform.devices.read` (owner, admin, manager) and `.edit` (owner, admin).

## Consequences

- Clearing browser data makes a device appear as a new one; the old row disappears after 90 days.
- A device without a connection is signed out when it reconnects; its offline till opens at most 12 hours more
  (ADR 0099).
- Names like "Chrome on Android" come from the user agent and can be wrong (an iPad says it is a Mac).
- A sign-in of someone in several organizations ends in all of them when one signs the device out.
- VERIFY with the works council or data-protection adviser where there is one: the list shows who used which device
  last.
