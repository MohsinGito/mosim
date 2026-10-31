// Releasing is the user's call: sessions can't push, deploy, upload or submit.
export const NO_RELEASE = [
  'Bash(git push:*)',
  'Bash(gh pr:*)',
  'Bash(gh release:*)',
  'Bash(bun run upload:*)',
  'Bash(bun run deploy:*)',
  'Bash(npx cdk:*)',
  'Bash(cdk:*)',
  'Bash(eas:*)',
  'Bash(npx eas:*)',
  'Bash(fastlane:*)',
  'Skill(upload-game-build)',
  'Skill(verify-dev-release)',
];
