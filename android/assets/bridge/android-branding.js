/* ==========================================================================
   FocusBox Android · 界面文案微调

   离线 APK 没有 Docker / 自托管概念，界面底部与「关于」卡片里的版本号
   也来自网页版的旧值。这里在页面渲染后做少量替换，不改动网页版源码。
   ========================================================================== */
(function () {
  'use strict';

  var VERSION = '1.2.1';

  function patchSidebar() {
    var meta = document.querySelector('.sidebar-meta');
    if (!meta || meta.dataset.androidBranded === '1') return;
    var spans = meta.querySelectorAll('span');
    if (spans.length < 3) return;
    spans[0].textContent = 'v' + VERSION;
    spans[2].textContent = '离线版';
    meta.dataset.androidBranded = '1';
  }

  function patchAbout() {
    var about = document.querySelector('.about-card');
    if (!about || about.dataset.androidBranded === '1') return;

    var version = about.querySelector('.about-head p');
    if (version) version.textContent = '版本 ' + VERSION + ' · 离线版';

    var desc = about.querySelector('.about-desc');
    if (desc) {
      desc.textContent =
        '一个把随记、番茄钟与任务清单放在一起的离线效率工具。所有数据只保存在这台手机上，换机或重装前请先导出备份。';
    }

    about.querySelectorAll('.about-tags .tag').forEach(function (tag) {
      if (tag.textContent.indexOf('Docker') >= 0) tag.textContent = '数据仅存本机';
      else if (tag.textContent.indexOf('备忘') >= 0) tag.textContent = '随记';
    });

    about.querySelectorAll('.about-links div').forEach(function (block) {
      var heading = block.querySelector('strong');
      if (heading && heading.textContent.indexOf('技术栈') >= 0) {
        var text = block.querySelector('p');
        if (text) text.textContent = 'Android WebView + 内置离线数据层，界面与数据都打包在安装包内。';
      }
    });

    about.dataset.androidBranded = '1';
  }

  function patchDockerNotes() {
    document.querySelectorAll('.setting-note p').forEach(function (note) {
      if (note.textContent.indexOf('Docker') < 0) return;
      var box = note.closest('.setting-note');
      if (box) box.hidden = true;
    });
  }

  function patchAll() {
    patchSidebar();
    patchAbout();
    patchDockerNotes();
  }

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || window.setTimeout)(function () {
      scheduled = false;
      patchAll();
    }, 16);
  }

  document.addEventListener('DOMContentLoaded', patchAll);
  if (document.body) {
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    patchAll();
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
      patchAll();
    });
  }
})();
