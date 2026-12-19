# Variable write review

DB-23 uses one transaction per request at READ COMMITTED. Take the global shared library lock before the existing organization lock. Check the active user and roles again in fresh statements after the wait. Universal maintenance takes the global lock exclusively. The scenarios below describe the expected outcomes for synthetic variables.

| Concurrent changes | First transaction commits | Waiting transaction | Surviving data |
| --- | --- | --- | --- |
| Delete parent P and create child C using P | Delete | Create receives 422 library_invalid with reference_unavailable | Neither row exists |
| Same pair in reverse order | Create | Delete receives 409 library_in_use naming C | Both rows and the edge remain |
| Remove option X from P and edit C to start requiring X | Remove X | Edit receives 422 library_invalid with option_missing | Previous C and the new P remain compatible |
| Same pair in reverse order | Edit C | Parent receives 409 library_dependency_conflict naming C | X remains on P |
| Downgrade a manager to viewer while a delete waits | Downgrade | Delete receives 403 role_required before revision checks | Variable and all references survive |

A form copy is an independent snapshot. Only incoming variable references block deletion until DB-24 adds template items. Organization owners and admins need all blockers across their organization even on a project route. Project managers may see only their own project's blockers. A project usage preview can therefore be narrower than a refusal.

## Local verification on 2026-12-17

The disposable API suite uses two connections and verifies a blocked advisory lock before committing the first writer. The waiting child create received 422 after a parent delete. In the opposite order DELETE received 409 with the new child. Removing an option first rejected the waiting comparison with 422 option_missing. Tightening a text bound rejected the waiting comparison with 422 reference_type. Simultaneous saves at one revision yielded one revision advance and one 412. Two edits forming a cycle left only the first link. Downgrading a manager before a waiting stale DELETE returned 403 and preserved the row.

The atomic pair test submits the child first, checks resolved UUIDs and input order, and checks both rollback on a later code collision and the 409 refusal when a saved child still needs the removed option. This last refusal was checked sequentially. The temporary database and role fixtures are isolated from the shared development and hosted databases.

## Dependency column follow-up, 2026-12-19

Creation with a shared column and replacement that introduced the same column anywhere in a dependent chain both failed their new regression tests before the follow-up migration. With the migration, all 166 focused library and schema-3 tests passed. Required ancestors are counted by UUID, including those reached through multiple paths. Alternatives may share a column until one variable requires them together.
