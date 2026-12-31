# Security Specification — SysNest Google Cloud Sync

## 1. Data Invariants
1. **Strict Owner Isolation**: Every document under `/users/{userId}/...` belongs solely to `request.auth.uid == userId`. No cross-user reads, lists, writes, or deletes are permitted.
2. **Verified Identity**: All writes mandate `request.auth != null && request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` cannot change after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
4. **No Credentials in Cloud**: Tapo passwords, RTSP passwords, Alexa tokens, Home Assistant tokens, and Giga Hub passwords are NEVER stored in Firestore.
5. **Bounded Payloads**: Every string enforces a `.size()` limit matching `firebase-blueprint.json`; arrays are strictly bounded (`groups <= 20`, `memberKeys <= 50`, `syncDays <= 7`) with element type checks.
6. **Valid IDs**: All document IDs (`userId`, `deviceKey`, `groupKey`) match `^[a-zA-Z0-9_\-]+$` with length `1..128`.
7. **Strict Key Allowlists**: Create enforces `hasAll` + `hasOnly`; update enforces `affectedKeys().hasOnly(...)` in named action branches wrapped by `isValid[Entity](incoming())`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with `PERMISSION_DENIED`)
1. **Cross-user Read**: User B executes `get(/users/userA/devices/dev1)` -> DENIED (`isOwner(userId)`).
2. **Cross-user List**: User B executes `list(/users/userA/devices)` -> DENIED (`resource.data.ownerId == request.auth.uid`).
3. **Identity Spoofing on Create**: User A creates `/users/userA/devices/dev1` with `ownerId: "userB"` -> DENIED (`data.ownerId == request.auth.uid`).
4. **Unverified Email Write**: User A with `email_verified: false` creates `/users/userA/settings/preferences` -> DENIED (`isVerified()`).
5. **Shadow Field Injection**: User A creates device with extra ghost field `isAdmin: true` -> DENIED (`hasOnly(...)`).
6. **Shadow Field Update**: User A updates device with ghost field `ownerId: "userB"` or `hacked: 1` -> DENIED (`affectedKeys().hasOnly(...)` + immutability).
7. **Poisoned Document ID**: User A creates `/users/userA/devices/` + 150-char string or `bad$id` -> DENIED (`isValidId(deviceKey)`).
8. **Type Poisoning on Update**: User A updates `name` to boolean `true` or integer `42` -> DENIED (`isValidSyncedDevice(incoming())`).
9. **Oversized String DoS**: User A writes `description` with 5000 characters -> DENIED (`size() <= 300`).
10. **Unbounded Array Injection**: User A writes `memberKeys` with 100 items -> DENIED (`size() <= 50`).
11. **Forged Timestamp**: User A creates a group with `createdAt` set to a client past timestamp -> DENIED (`createdAt == request.time`).
12. **PII Leak**: User B attempts `get(/users/userA/profile/info)` -> DENIED (`isOwner(userId)`).
