import type { PreferenceSafetyOperation } from '../preference-safety-coordinator';
import {
  intersectReplicaReadScopes,
  readExactReplicaReadScope,
  replicaReadScopeFingerprint,
  type ReplicaReadScope,
} from './read-scope-policy';

/**
 * Panel-local leases imposed by the background safety barrier. A preference
 * snapshot can prove a ceiling is satisfied, but only a coordinator release
 * proves the matching journal deletion was durable. Both proofs are required.
 */
export class RemoteReadScopeSafetyGates {
  readonly #gates = new Map<string, {
    readonly scope: ReplicaReadScope;
    readonly operation: PreferenceSafetyOperation;
  }>();
  readonly #committedReleases = new Set<string>();

  prepare(
    requestId: string,
    scope: ReplicaReadScope,
    operation: PreferenceSafetyOperation = 'read-narrow',
  ): boolean {
    const exact = readExactReplicaReadScope(scope);
    if (!isRequestId(requestId) || !exact) return false;
    this.#gates.set(requestId, { scope: exact, operation });
    this.#committedReleases.delete(requestId);
    return true;
  }

  /**
   * `scopeAfterReset` is what a reset commits. A reset holds reading at Page
   * only while it runs, and commits the default scope, which is broader
   * (D66): once it is committed, that scope is its ceiling (D250). A panel
   * that still holds broader settings of before stays under it until the
   * reset's own settings reach it.
   */
  authorizeCommittedRelease(
    requestId: string,
    scopeAfterReset?: ReplicaReadScope,
  ): boolean {
    const gate = this.#gates.get(requestId);
    if (!gate) return false;
    const raised = gate.operation === 'reset' && scopeAfterReset
      ? readExactReplicaReadScope(scopeAfterReset)
      : undefined;
    if (raised) this.#gates.set(requestId, { ...gate, scope: raised });
    this.#committedReleases.add(requestId);
    return true;
  }

  releaseSatisfied(committedScope: ReplicaReadScope): number {
    const committed = readExactReplicaReadScope(committedScope);
    if (!committed) return 0;
    let released = 0;
    for (const [requestId, gate] of this.#gates) {
      if (
        !this.#committedReleases.has(requestId) ||
        !isNoBroaderThan(committed, gate.scope)
      ) continue;
      this.#gates.delete(requestId);
      this.#committedReleases.delete(requestId);
      released += 1;
    }
    return released;
  }

  scopes(): readonly ReplicaReadScope[] {
    return Object.freeze([...this.#gates.values()].map(({ scope }) => scope));
  }
}

function isNoBroaderThan(
  candidate: ReplicaReadScope,
  ceiling: ReplicaReadScope,
): boolean {
  return replicaReadScopeFingerprint(
    intersectReplicaReadScopes(candidate, ceiling),
  ) === replicaReadScopeFingerprint(candidate);
}

function isRequestId(value: string): boolean {
  return value.length > 0 && value.length <= 128;
}
