import {
  ceilingPolicy,
  BOUNDARY_NAMES,
  foundationCloudformationPolicy,
  foundationPipelinePolicy,
  foundationTrust,
  PREFIX,
} from './delivery.ts';

/** Documentos IAM que debe crear una persona con permisos de administración (prerrequisitos). */
export function adminDocuments(): Record<string, unknown> {
  return {
    [`${BOUNDARY_NAMES.runtime}.policy.json`]: ceilingPolicy('runtime'),
    [`${BOUNDARY_NAMES.delivery}.policy.json`]: ceilingPolicy('delivery'),
    [`${PREFIX}foundation.policy.json`]: foundationPipelinePolicy(),
    [`${PREFIX}foundation.trust.json`]: foundationTrust('foundation'),
    [`${PREFIX}foundation-cloudformation.policy.json`]: foundationCloudformationPolicy(),
    [`${PREFIX}foundation-cloudformation-transition.policy.json`]:
      foundationCloudformationPolicy(true),
    [`${PREFIX}foundation-cloudformation.trust.json`]: foundationTrust('foundation-cloudformation'),
  };
}
