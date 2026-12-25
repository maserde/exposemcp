/** The official Node.js for the protected copy. The checksums are from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt */
export const NODE_VERSION = '24.24.0';

const CHECKSUMS: Record<string, string> = {
  'darwin-arm64': 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  'darwin-x64': '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
  'linux-arm64': 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
  'linux-x64': 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
};

export function nodeRelease(platform = `${process.platform}-${process.arch}`) {
  const checksum = Object.hasOwn(CHECKSUMS, platform) ? CHECKSUMS[platform] : undefined;
  if (!checksum) {
    throw new Error(`The host runner does not support this system (${platform}).`);
  }
  const folder = `node-v${NODE_VERSION}-${platform}`;
  return { folder, checksum, url: `https://nodejs.org/dist/v${NODE_VERSION}/${folder}.tar.gz` };
}
