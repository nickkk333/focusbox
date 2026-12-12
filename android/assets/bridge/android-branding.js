/* ==========================================================================
   FocusBox Android · 界面文案微调

   离线 APK 没有服务器概念，界面底部与「关于」卡片里的版本号
   也来自网页版的旧值。这里在页面渲染后做少量替换，不改动网页版源码。
   ========================================================================== */
(function () {
  'use strict';

  var VERSION = '1.6.2';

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
        '一个把随记、番茄钟与任务清单放在一起的离线效率工具。数据只保存在这台手机上，可在设置中通过 WebDAV 备份到网盘或 NAS。';
    }

    about.querySelectorAll('.about-links div').forEach(function (block) {
      var heading = block.querySelector('strong');
      if (heading && heading.textContent.indexOf('技术栈') >= 0) {
        var text = block.querySelector('p');
        if (text) text.textContent = 'Android WebView + 内置离线数据层，通过原生 WebDAV 客户端备份到网盘或 NAS。';
      }
    });

    about.dataset.androidBranded = '1';
  }

  function patchAll() {
    patchSidebar();
    patchAbout();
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
