import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  increment,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-liveconnect-family-rules';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

type CaseResult = { name: string; ok: boolean; error?: string };

async function run() {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: process.env.FIRESTORE_EMULATOR_HOST?.split(':')[0] || '127.0.0.1',
      port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':')[1] || 8080),
    },
  });

  const results: CaseResult[] = [];
  async function testCase(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS: ${name}`);
    } catch (err: any) {
      results.push({ name, ok: false, error: err?.message || String(err) });
      console.error(`FAIL: ${name} -> ${err?.message || err}`);
    }
  }

  const verifiedClaims = (email: string) => ({
    email,
    email_verified: true,
    firebase: { sign_in_provider: 'password' as const },
  });

  const seedBaseline = async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();

      // Family A: open join (joinApprovalRequired = false)
      await setDoc(doc(db, 'families', 'famA'), {
        id: 'famA',
        name: 'Family Alpha',
        ownerId: 'ownerA',
        memberCount: 1,
        maxMembers: 5000,
        joinApprovalRequired: false,
        onlyAdminsCanSend: false,
        inviteCode: 'CODEA12345',
        inviteLinkEnabled: true,
        pinnedMessages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'families', 'famA', 'members', 'ownerA'), {
        userId: 'ownerA',
        familyId: 'famA',
        role: 'owner',
        status: 'active',
        displayName: 'Owner A',
        username: 'ownera',
      });
      await setDoc(doc(db, 'family_invite_links', 'CODEA12345'), {
        code: 'CODEA12345',
        familyId: 'famA',
        familyName: 'Family Alpha',
        enabled: true,
      });

      // Family B: approval required (joinApprovalRequired = true)
      await setDoc(doc(db, 'families', 'famB'), {
        id: 'famB',
        name: 'Family Beta',
        ownerId: 'ownerB',
        memberCount: 1,
        maxMembers: 5000,
        joinApprovalRequired: true,
        onlyAdminsCanSend: false,
        inviteCode: 'CODEB12345',
        inviteLinkEnabled: true,
        pinnedMessages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'families', 'famB', 'members', 'ownerB'), {
        userId: 'ownerB',
        familyId: 'famB',
        role: 'owner',
        status: 'active',
        displayName: 'Owner B',
        username: 'ownerb',
      });
      await setDoc(doc(db, 'family_invite_links', 'CODEB12345'), {
        code: 'CODEB12345',
        familyId: 'famB',
        familyName: 'Family Beta',
        enabled: true,
      });

      // Family C: invite link disabled
      await setDoc(doc(db, 'families', 'famC'), {
        id: 'famC',
        name: 'Family Closed',
        ownerId: 'ownerA',
        memberCount: 1,
        maxMembers: 5000,
        joinApprovalRequired: false,
        onlyAdminsCanSend: false,
        inviteCode: 'CODEC12345',
        inviteLinkEnabled: false,
        pinnedMessages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'families', 'famC', 'members', 'ownerA'), {
        userId: 'ownerA',
        familyId: 'famC',
        role: 'owner',
        status: 'active',
        displayName: 'Owner A',
        username: 'ownera',
      });
      await setDoc(doc(db, 'family_invite_links', 'CODEC12345'), {
        code: 'CODEC12345',
        familyId: 'famC',
        familyName: 'Family Closed',
        enabled: false,
      });

      // Pending user in Family B
      await setDoc(doc(db, 'families', 'famB', 'members', 'pendingUser'), {
        userId: 'pendingUser',
        familyId: 'famB',
        role: 'member',
        status: 'pending',
        inviteCode: 'CODEB12345',
        displayName: 'Pending User',
        username: 'pendinguser',
      });
      await setDoc(doc(db, 'families', 'famB', 'requests', 'pendingUser'), {
        userId: 'pendingUser',
        familyId: 'famB',
        status: 'pending',
        inviteCode: 'CODEB12345',
        displayName: 'Pending User',
        username: 'pendinguser',
      });

      // Removed user in Family A
      await setDoc(doc(db, 'families', 'famA', 'members', 'removedUser'), {
        userId: 'removedUser',
        familyId: 'famA',
        role: 'member',
        status: 'removed',
        displayName: 'Removed User',
        username: 'removeduser',
      });

      // Left user in Family A
      await setDoc(doc(db, 'families', 'famA', 'members', 'leftUser'), {
        userId: 'leftUser',
        familyId: 'famA',
        role: 'member',
        status: 'left',
        displayName: 'Left User',
        username: 'leftuser',
      });

      // Admin-issued direct invite for invitedUser to join Family B
      await setDoc(doc(db, 'users', 'invitedUser', 'family_invites', 'inv_123'), {
        id: 'inv_123',
        familyId: 'famB',
        familyName: 'Family Beta',
        inviterId: 'ownerB',
        inviterName: 'Owner B',
        inviteeId: 'invitedUser',
        status: 'pending',
      });
    });
  };

  try {
    // 1. DENY: Join without any invite
    await testCase('DENY uninvited join directly as active (familyId only)', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'families', 'famA', 'members', 'outsider'), {
          userId: 'outsider',
          familyId: 'famA',
          role: 'member',
          status: 'active',
          displayName: 'Outsider',
          username: 'outsider',
        })
      );
    });

    // 2. DENY: Join with bogus invite code
    await testCase('DENY join as active with bogus inviteCode', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'families', 'famA', 'members', 'outsider'), {
          userId: 'outsider',
          familyId: 'famA',
          role: 'member',
          status: 'active',
          inviteCode: 'FAKECODE99',
        })
      );
    });

    // 3. DENY: Join with disabled invite link
    await testCase('DENY join as active with disabled invite link', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'families', 'famC', 'members', 'outsider'), {
          userId: 'outsider',
          familyId: 'famC',
          role: 'member',
          status: 'active',
          inviteCode: 'CODEC12345',
        })
      );
    });

    // 4. DENY: Cross-family invite code
    await testCase('DENY join Family A using Family B invite code', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'families', 'famA', 'members', 'outsider'), {
          userId: 'outsider',
          familyId: 'famA',
          role: 'member',
          status: 'active',
          inviteCode: 'CODEB12345',
        })
      );
    });

    // 5. DENY: Bypass approval-required family
    await testCase('DENY direct active join when joinApprovalRequired is true', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'families', 'famB', 'members', 'outsider'), {
          userId: 'outsider',
          familyId: 'famB',
          role: 'member',
          status: 'active',
          inviteCode: 'CODEB12345',
        })
      );
    });

    // 6. DENY: Self-approval on members/{uid}
    await testCase('DENY self-approval pending -> active on members/{uid}', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('pendingUser', verifiedClaims('p@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'families', 'famB', 'members', 'pendingUser'), {
          status: 'active',
        })
      );
    });

    // 7. DENY: Self-approval on requests/{uid}
    await testCase('DENY self-approval pending -> approved on requests/{uid}', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('pendingUser', verifiedClaims('p@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'families', 'famB', 'requests', 'pendingUser'), {
          status: 'approved',
        })
      );
    });

    // 8. DENY: Removed member self-rejoin
    await testCase('DENY removed member self-rejoin even with valid invite code', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('removedUser', verifiedClaims('r@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'families', 'famA', 'members', 'removedUser'), {
          status: 'active',
          role: 'member',
          inviteCode: 'CODEA12345',
        })
      );
    });

    // 9. DENY: Left member self-rejoin without invite
    await testCase('DENY left member self-rejoin without valid invite', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('leftUser', verifiedClaims('l@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'families', 'famA', 'members', 'leftUser'), {
          status: 'active',
          role: 'member',
        })
      );
    });

    // 10. DENY: Changing familyId on family_invite_links update
    await testCase('DENY updating family_invite_links to a different familyId', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('ownerA', verifiedClaims('a@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'family_invite_links', 'CODEA12345'), {
          familyId: 'famB',
        })
      );
    });

    // 11. DENY: Cross-family invite link hijack
    await testCase('DENY ownerB overwriting famA invite link', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('ownerB', verifiedClaims('b@example.com')).firestore();
      await assertFails(
        updateDoc(doc(db, 'family_invite_links', 'CODEA12345'), {
          familyName: 'Hijacked',
        })
      );
    });

    // 12. DENY: Spoofing user family_memberships as active without member doc
    await testCase('DENY spoofing users/{uid}/family_memberships as active without active member doc', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('outsider', verifiedClaims('out@example.com')).firestore();
      await assertFails(
        setDoc(doc(db, 'users', 'outsider', 'family_memberships', 'famA'), {
          userId: 'outsider',
          familyId: 'famA',
          role: 'member',
          status: 'active',
        })
      );
    });

    // 13. ALLOW: Create family batch
    await testCase('ALLOW creating a new family atomically', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('creator1', verifiedClaims('c1@example.com')).firestore();
      const batch = writeBatch(db);
      batch.set(doc(db, 'families', 'famNew'), {
        id: 'famNew',
        name: 'New Family',
        ownerId: 'creator1',
        memberCount: 1,
        maxMembers: 5000,
        joinApprovalRequired: false,
        onlyAdminsCanSend: false,
        inviteCode: 'CODENEW123',
        inviteLinkEnabled: true,
        pinnedMessages: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'families', 'famNew', 'members', 'creator1'), {
        userId: 'creator1',
        familyId: 'famNew',
        role: 'owner',
        status: 'active',
        displayName: 'Creator',
      });
      batch.set(doc(db, 'users', 'creator1', 'family_memberships', 'famNew'), {
        userId: 'creator1',
        familyId: 'famNew',
        role: 'owner',
        status: 'active',
      });
      batch.set(doc(db, 'family_invite_links', 'CODENEW123'), {
        code: 'CODENEW123',
        familyId: 'famNew',
        familyName: 'New Family',
        enabled: true,
      });
      await assertSucceeds(batch.commit());
    });

    // 14. ALLOW: Join open family via valid invite link
    await testCase('ALLOW joining open family via valid invite link atomically', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('joiner1', verifiedClaims('j1@example.com')).firestore();
      const batch = writeBatch(db);
      batch.set(doc(db, 'families', 'famA', 'members', 'joiner1'), {
        userId: 'joiner1',
        familyId: 'famA',
        role: 'member',
        status: 'active',
        inviteCode: 'CODEA12345',
      });
      batch.set(doc(db, 'users', 'joiner1', 'family_memberships', 'famA'), {
        userId: 'joiner1',
        familyId: 'famA',
        role: 'member',
        status: 'active',
      });
      batch.update(doc(db, 'families', 'famA'), {
        memberCount: increment(1),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    // 15. ALLOW: Request to join approval-required family
    await testCase('ALLOW pending join request on approval-required family with valid invite link', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('reqUser', verifiedClaims('req@example.com')).firestore();
      const batch = writeBatch(db);
      batch.set(doc(db, 'families', 'famB', 'requests', 'reqUser'), {
        userId: 'reqUser',
        familyId: 'famB',
        status: 'pending',
        inviteCode: 'CODEB12345',
      });
      batch.set(doc(db, 'families', 'famB', 'members', 'reqUser'), {
        userId: 'reqUser',
        familyId: 'famB',
        role: 'member',
        status: 'pending',
        inviteCode: 'CODEB12345',
      });
      batch.set(doc(db, 'users', 'reqUser', 'family_memberships', 'famB'), {
        userId: 'reqUser',
        familyId: 'famB',
        role: 'member',
        status: 'pending',
      });
      await assertSucceeds(batch.commit());
    });

    // 16. ALLOW: Owner approves pending join request
    await testCase('ALLOW family owner approving pending join request', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('ownerB', verifiedClaims('b@example.com')).firestore();
      const batch = writeBatch(db);
      batch.update(doc(db, 'families', 'famB', 'requests', 'pendingUser'), {
        status: 'approved',
        reviewedBy: 'ownerB',
      });
      batch.update(doc(db, 'families', 'famB', 'members', 'pendingUser'), {
        status: 'active',
        role: 'member',
      });
      batch.set(doc(db, 'users', 'pendingUser', 'family_memberships', 'famB'), {
        userId: 'pendingUser',
        familyId: 'famB',
        role: 'member',
        status: 'active',
      });
      batch.update(doc(db, 'families', 'famB'), {
        memberCount: increment(1),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    // 17. ALLOW: Direct invite accept (atomic batch)
    await testCase('ALLOW accepting admin-issued direct invite atomically', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('invitedUser', verifiedClaims('inv@example.com')).firestore();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', 'invitedUser', 'family_invites', 'inv_123'), {
        status: 'accepted',
        respondedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'families', 'famB', 'members', 'invitedUser'), {
        userId: 'invitedUser',
        familyId: 'famB',
        role: 'member',
        status: 'active',
        inviteId: 'inv_123',
      });
      batch.set(doc(db, 'users', 'invitedUser', 'family_memberships', 'famB'), {
        userId: 'invitedUser',
        familyId: 'famB',
        role: 'member',
        status: 'active',
      });
      batch.update(doc(db, 'families', 'famB'), {
        memberCount: increment(1),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    // 18. ALLOW: Left member rejoining open family via valid invite link
    await testCase('ALLOW left member rejoining open family with valid invite link', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('leftUser', verifiedClaims('l@example.com')).firestore();
      const batch = writeBatch(db);
      batch.update(doc(db, 'families', 'famA', 'members', 'leftUser'), {
        status: 'active',
        role: 'member',
        inviteCode: 'CODEA12345',
      });
      batch.set(doc(db, 'users', 'leftUser', 'family_memberships', 'famA'), {
        userId: 'leftUser',
        familyId: 'famA',
        role: 'member',
        status: 'active',
      });
      batch.update(doc(db, 'families', 'famA'), {
        memberCount: increment(1),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    // 19. ALLOW: Active member leaving family atomically
    await testCase('ALLOW active member leaving family atomically', async () => {
      await seedBaseline();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'families', 'famA', 'members', 'm1'), {
          userId: 'm1',
          familyId: 'famA',
          role: 'member',
          status: 'active',
        });
        await setDoc(doc(db, 'users', 'm1', 'family_memberships', 'famA'), {
          userId: 'm1',
          familyId: 'famA',
          role: 'member',
          status: 'active',
        });
        await updateDoc(doc(db, 'families', 'famA'), { memberCount: 2 });
      });
      const db = testEnv.authenticatedContext('m1', verifiedClaims('m1@example.com')).firestore();
      const batch = writeBatch(db);
      batch.update(doc(db, 'families', 'famA', 'members', 'm1'), {
        status: 'left',
        role: 'member',
      });
      batch.delete(doc(db, 'users', 'm1', 'family_memberships', 'famA'));
      batch.update(doc(db, 'families', 'famA'), {
        memberCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    // 20. ALLOW: Owner updating own invite link enabled state (same familyId & code)
    await testCase('ALLOW owner disabling own invite link with same familyId', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('ownerA', verifiedClaims('a@example.com')).firestore();
      await assertSucceeds(
        updateDoc(doc(db, 'family_invite_links', 'CODEA12345'), {
          enabled: false,
        })
      );
    });

    // 21. ALLOW: Pending requester canceling their own request (delete)
    await testCase('ALLOW pending requester canceling their own request', async () => {
      await seedBaseline();
      const db = testEnv.authenticatedContext('pendingUser', verifiedClaims('p@example.com')).firestore();
      await assertSucceeds(deleteDoc(doc(db, 'families', 'famB', 'requests', 'pendingUser')));
    });
  } finally {
    await testEnv.cleanup();
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})`);
  assert.equal(failed, 0, `${failed} Firestore rules test(s) failed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
