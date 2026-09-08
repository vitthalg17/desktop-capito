// Runs the shell against a local `next dev` instead of production.
// Kept as a script rather than an inline env assignment, because the syntax for
// that differs between PowerShell, cmd and sh and this has to work in all three.
const { spawn } = require('node:child_process');
const electron = require('electron');

const url = process.argv[2] || process.env.CAPITO_URL || 'http://localhost:3000';
console.log(`Starting Capito desktop against ${url}`);

const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CAPITO_URL: url,
    NODE_ENV: 'development',
    // electron.exe is a GUI binary on Windows, so main-process console output
    // goes nowhere without this. Debugging the sign-in handoff blind is no fun.
    ELECTRON_ENABLE_LOGGING: '1',
  },
});

child.on('close', (code) => process.exit(code ?? 0));
