/*
 * 把 Windows PE 可执行文件的子系统改为 IMAGE_SUBSYSTEM_WINDOWS_GUI。
 *
 * Node 自带的 node.exe 是控制台程序；直接运行 SEA 生成的 EXE 时，
 * 开机自启会闪出一个黑色控制台窗口。改成 GUI 子系统后，程序没有控制台，
 * 日志写入 %LOCALAPPDATA%\FocusBox\data\logs\desktop.log。
 *
 * 用法：node scripts/patch-pe-subsystem.cjs <exe>
 */

const fs = require('node:fs');

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/patch-pe-subsystem.cjs <exe>');
  process.exit(1);
}

const fd = fs.openSync(file, 'r+');
try {
  const dos = Buffer.alloc(0x40);
  fs.readSync(fd, dos, 0, dos.length, 0);
  if (dos.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error('不是有效的 Windows EXE（缺少 MZ 头）');
  }
  const peOffset = dos.readUInt32LE(0x3c);
  const signature = Buffer.alloc(4);
  fs.readSync(fd, signature, 0, 4, peOffset);
  if (signature.toString('hex') !== '50450000') {
    throw new Error('不是有效的 PE 文件');
  }
  const optionalHeader = peOffset + 4 + 20;
  const magicBuffer = Buffer.alloc(2);
  fs.readSync(fd, magicBuffer, 0, 2, optionalHeader);
  const magic = magicBuffer.readUInt16LE(0);
  if (magic !== 0x10b && magic !== 0x20b) {
    throw new Error(`未知的 PE 可选头类型：0x${magic.toString(16)}`);
  }
  const subsystemOffset = optionalHeader + 68;
  const before = Buffer.alloc(2);
  fs.readSync(fd, before, 0, 2, subsystemOffset);
  fs.writeSync(fd, Buffer.from([2, 0]), 0, 2, subsystemOffset);
  console.log(
    `PE subsystem: ${before.readUInt16LE(0)} -> 2 (${file})`
  );
} finally {
  fs.closeSync(fd);
}
