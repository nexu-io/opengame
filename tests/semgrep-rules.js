// Run with semgrep scan --test --config .security/semgrep-rules.yml tests/semgrep-rules.js
// ruleid: opengame-forbid-node-vm
import vm from 'node:vm';
// ruleid: opengame-forbid-node-vm
import * as legacyVm from 'vm';
// ruleid: opengame-forbid-node-vm
import { Script as VmScript } from 'node:vm';
// ruleid: opengame-forbid-node-vm
import 'vm';
// ruleid: opengame-forbid-node-vm
require('node:vm');
// ruleid: opengame-forbid-node-vm
import('vm');
// ok: opengame-forbid-node-vm
import 'node:path';
// ok: opengame-forbid-node-vm
import './vm.js';

export { vm, legacyVm, VmScript };
