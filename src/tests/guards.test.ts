import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCanActOn, hasRequiredPermission, type MemberInfo } from '../lib/guards.js';

const admin: MemberInfo = { id: 'admin', topRolePosition: 3 };
const mod: MemberInfo = { id: 'mod', topRolePosition: 2 };
const member: MemberInfo = { id: 'member', topRolePosition: 0 };
const owner: MemberInfo = { id: 'owner', topRolePosition: 0, isGuildOwner: true };

test('checkCanActOn: allows acting on a lower-ranked member', () => {
  assert.equal(checkCanActOn(admin, member), null);
  assert.equal(checkCanActOn(mod, member), null);
});

test('checkCanActOn: refuses self-moderation', () => {
  assert.match(checkCanActOn(admin, admin) ?? '', /toi-même/);
  assert.match(checkCanActOn(member, member) ?? '', /toi-même/);
});

test('checkCanActOn: refuses when target rank is equal or higher', () => {
  assert.match(checkCanActOn(mod, admin) ?? '', /hiérarchie/);
  assert.match(checkCanActOn(admin, admin) ?? '', /toi-même/);
  assert.match(checkCanActOn(member, mod) ?? '', /hiérarchie/);
});

test('checkCanActOn: refusal reasons are French strings', () => {
  const reason = checkCanActOn(member, admin);
  assert.ok(typeof reason === 'string' && reason.length > 0);
});

test('checkCanActOn: guild owner outranks every role and cannot be moderated', () => {
  assert.equal(checkCanActOn(owner, member), null);
  assert.equal(checkCanActOn(owner, admin), null);
  assert.match(checkCanActOn(admin, owner) ?? '', /hiérarchie/);
  assert.match(checkCanActOn(mod, owner) ?? '', /hiérarchie/);
});

test('hasRequiredPermission: checks permission and allows guild owner override', () => {
  const checker = { has: (permission: bigint) => permission === 8n };
  assert.equal(hasRequiredPermission(checker, 8n), true);
  assert.equal(hasRequiredPermission(checker, 16n), false);
  assert.equal(hasRequiredPermission(null, 8n), false);
  assert.equal(hasRequiredPermission(null, 8n, true), true);
});