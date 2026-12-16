import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCanActOn, type MemberInfo } from '../lib/guards.js';

const admin: MemberInfo = { id: 'admin', topRolePosition: 3 };
const mod: MemberInfo = { id: 'mod', topRolePosition: 2 };
const member: MemberInfo = { id: 'member', topRolePosition: 0 };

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