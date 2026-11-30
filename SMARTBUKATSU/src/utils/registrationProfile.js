export function hasRegistrationConsent(consent) {
  return consent?.minimumAgeConfirmed === true &&
    consent.minorConsentRequirementAcknowledged === true &&
    Boolean(consent.termsVersion && consent.privacyPolicyVersion);
}

export function needsRegistrationProfile(user, profile) {
  if (!profile) return true;
  if (profile.activeTeamId || profile.teamIds?.some?.(Boolean)) return false;
  const social = user.providerData?.some(({ providerId }) =>
    providerId === "google.com" || providerId === "apple.com");
  const name = typeof profile.name === "string" && profile.name.trim();
  return Boolean(social && (!name || !hasRegistrationConsent(profile.legalConsent)));
}
