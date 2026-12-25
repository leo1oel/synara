import { SWARMS_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { isServerBetaFeatureEnabled } from "../betaFeatureGate";

export { SWARMS_UNAVAILABLE_MESSAGE } from "@synara/shared/swarmCommand";

export const isServerSwarmsEnabled = (): boolean => isServerBetaFeatureEnabled(SWARMS_BETA_FEATURE);
