import Darwin

// Exchange the signed bundles in one filesystem operation. Open processes keep
// their original file handles, and the runner can keep serving the same path.
guard CommandLine.arguments.count == 3 else { exit(2) }
if renamex_np(CommandLine.arguments[1], CommandLine.arguments[2], UInt32(RENAME_SWAP)) != 0 {
  perror("Latent bundle exchange")
  exit(1)
}
