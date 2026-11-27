/* 小馆点餐 —— 顾客下单 + 商家实时提醒
 * 数据通过 WorkBuddy 云服务保存，两个页面/两台设备共享同一份订单。 */
(function () {
  'use strict';

  // 来自云服务 publicConfig，可随前端发布
  var publicConfig = {
    endpoint: 'https://order-bell.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_2g7SvF6j2LcjhCscssYmJn_FXnNIM1CKWlv0NyebJDIXr3IHadMzdqp'
  };

  var MENU = [
    { id: 'beef', name: '招牌牛肉面', desc: '慢炖牛腩 · 手工面', price: 28, icon: '🍜', category: '招牌推荐' },
    { id: 'tomato', name: '番茄鸡蛋面', desc: '酸甜开胃', price: 22, icon: '🍅', category: '招牌推荐' },
    { id: 'braised', name: '红烧肉饭', desc: '肥瘦相间 · 两荤一素', price: 26, icon: '🍚', category: '招牌推荐' },
    { id: 'chicken', name: '宫保鸡丁饭', desc: '微辣 · 下饭首选', price: 25, icon: '🍗', category: '招牌推荐' },
    { id: 'noodle', name: '麻酱拌面', desc: '香浓芝麻酱', price: 18, icon: '🥢', category: '主食' },
    { id: 'egg', name: '溏心煎蛋', desc: '加料', price: 3, icon: '🥚', category: '小食饮品' },
    { id: 'pickle', name: '爽口小菜', desc: '解腻', price: 6, icon: '🥒', category: '小食饮品' },
    { id: 'cola', name: '冰镇可乐', desc: '330ml', price: 5, icon: '🥤', category: '小食饮品' },
    { id: 'lemon', name: '手打柠檬茶', desc: '清爽', price: 8, icon: '🍋', category: '小食饮品' },
    { id: 'soy', name: '热豆浆', desc: '现磨', price: 4, icon: '🥛', category: '小食饮品' }
  ];

  var $ = function (id) { return document.getElementById(id); };
  var cart = {};
  var cloud = null;
  var seenIds = new Set();
  var firstFetchDone = false;
  var newOrderCount = 0;
  var soundOn = true;
  var toastTimer = null;
  var bannerTimer = null;
  var bizTimer = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) { return '¥' + Number(n || 0).toFixed(2); }

  function toast(msg, isError) {
    var el = $('toast');
    el.textContent = msg;
    el.className = isError ? 'toast error' : 'toast';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 3200);
  }

  function formatTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function statusText(s) {
    return s === 'done' ? '已完成' : (s === 'cancelled' ? '已取消' : '待处理');
  }

  function statusClass(s) {
    return s === 'done' ? 'status-done' : (s === 'cancelled' ? 'status-cancelled' : 'status-pending');
  }

  /* ---------- 顾客端：菜单与购物车 ---------- */

  function renderMenu() {
    var groups = [];
    MENU.forEach(function (d) {
      var g = groups.find(function (x) { return x.name === d.category; });
      if (!g) { g = { name: d.category, items: [] }; groups.push(g); }
      g.items.push(d);
    });
    $('dishCount').textContent = MENU.length;
    $('menuList').innerHTML = groups.map(function (g) {
      return '<div class="category-title">' + escapeHtml(g.name) + '</div>' +
        g.items.map(function (d) {
          return '<div class="dish">' +
            '<div class="dish-icon">' + d.icon + '</div>' +
            '<div class="dish-info">' +
              '<div class="dish-name">' + escapeHtml(d.name) + '</div>' +
              '<div class="dish-desc">' + escapeHtml(d.desc) + '</div>' +
              '<div class="dish-bottom">' +
                '<span class="price">' + money(d.price) + '</span>' +
                '<button class="add-btn" type="button" data-add="' + d.id + '" aria-label="添加' + escapeHtml(d.name) + '">+</button>' +
              '</div>' +
            '</div>' +
          '</div>';
        }).join('');
    }).join('');
  }

  function cartItems() {
    return MENU.filter(function (d) { return cart[d.id] > 0; }).map(function (d) {
      return { id: d.id, name: d.name, price: d.price, qty: cart[d.id] };
    });
  }

  function cartTotal() {
    return cartItems().reduce(function (sum, i) { return sum + i.price * i.qty; }, 0);
  }

  function renderCart() {
    var items = cartItems();
    $('total').textContent = money(cartTotal());
    if (!items.length) {
      $('cartItems').innerHTML = '<div class="empty-cart">还没选菜，点菜单上的 + 加进来吧</div>';
      return;
    }
    $('cartItems').innerHTML = items.map(function (i) {
      return '<div class="cart-item">' +
        '<span class="cart-item-name">' + escapeHtml(i.name) + '</span>' +
        '<span class="qty">' +
          '<button type="button" data-qty="' + i.id + '" data-step="-1">−</button>' +
          '<span>' + i.qty + '</span>' +
          '<button type="button" data-qty="' + i.id + '" data-step="1">+</button>' +
        '</span>' +
        '<span class="price">' + money(i.price * i.qty) + '</span>' +
      '</div>';
    }).join('');
  }

  function changeQty(id, step) {
    var next = (cart[id] || 0) + step;
    if (next <= 0) delete cart[id]; else cart[id] = next;
    renderCart();
  }

  async function submitOrder() {
    var items = cartItems();
    var tableNo = $('tableNo').value.trim();
    var note = $('note').value.trim();
    if (!items.length) { toast('请先选择菜品', true); return; }
    if (!tableNo) { toast('请填写桌号', true); $('tableNo').focus(); return; }
    if (!cloud) { toast('云服务未连接，请稍后再试', true); return; }

    var btn = $('submitBtn');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      var res = await cloud.database.from('orders').insert({
        table_no: tableNo,
        items: items.map(function (i) { return { name: i.name, price: i.price, qty: i.qty }; }),
        total: Number(cartTotal().toFixed(2)),
        note: note || null,
        status: 'pending'
      }).select();
      if (res.error) throw new Error(res.error.message || '写入失败');
      var order = (res.data || [])[0];
      if (!order) throw new Error('未返回订单号');

      cart = {};
      renderCart();
      $('note').value = '';
      localStorage.setItem('orderbell_last_order', String(order.id));
      await renderMyOrder();
      toast('下单成功，厨房已收到提醒');
    } catch (err) {
      toast('下单失败：' + (err && err.message ? err.message : '网络异常'), true);
    } finally {
      btn.disabled = false;
      btn.textContent = '提交订单';
    }
  }

  async function renderMyOrder() {
    var box = $('myOrder');
    var id = localStorage.getItem('orderbell_last_order');
    if (!id || !cloud) { box.classList.add('hidden'); return; }
    var res = await cloud.database.from('orders')
      .select('id, table_no, items, total, status, note, created_at')
      .eq('id', Number(id)).maybeSingle();
    if (res.error || !res.data) { box.classList.add('hidden'); return; }
    var o = res.data;
    box.classList.remove('hidden');
    $('myOrderBody').innerHTML =
      '<div class="order-line">订单号 <strong>#' + o.id + '</strong> · ' + escapeHtml(o.table_no) + ' 桌 · ' + money(o.total) + '</div>' +
      '<div class="order-line">' + escapeHtml((o.items || []).map(function (i) { return i.name + '×' + i.qty; }).join('、')) + '</div>' +
      (o.note ? '<div class="order-line">备注：' + escapeHtml(o.note) + '</div>' : '') +
      '<div class="order-line">状态：<span class="status-tag ' + statusClass(o.status) + '">' + statusText(o.status) + '</span>' +
      (o.status === 'pending' ? ' · 厨房正在准备' : '') + '</div>';
  }

  /* ---------- 商家端：轮询、提醒、处理订单 ---------- */

  function playBeep() {
    if (!soundOn) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      [880, 1174, 880].forEach(function (freq, i) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        var t = ctx.currentTime + i * 0.19;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.22, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.18);
      });
      setTimeout(function () { ctx.close(); }, 1400);
    } catch (e) { /* 浏览器禁止音频时静默 */ }
  }

  function alertNewOrders(orders) {
    playBeep();
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        var body = orders.map(function (o) {
          return o.table_no + '桌 · ' + (o.items || []).length + ' 项 · ' + money(o.total);
        }).join('\n');
        new Notification('🔔 新订单来了！', { body: body, tag: 'orderbell' });
      } catch (e) { /* 某些浏览器不允许后台弹窗 */ }
    }
    newOrderCount += orders.length;
    $('navBadge').textContent = newOrderCount;
    $('navBadge').classList.remove('hidden');

    var banner = $('alertBanner');
    banner.textContent = '🔔 新订单！' + orders.map(function (o) {
      return o.table_no + '桌（' + money(o.total) + '）';
    }).join('、');
    banner.classList.remove('hidden');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { banner.classList.add('hidden'); }, 20000);
  }

  function renderOrders(rows) {
    var list = $('orderList');
    if (!rows.length) {
      list.innerHTML = '<div class="empty-cart">还没有订单，去顾客端下一单试试</div>';
      return;
    }
    list.innerHTML = rows.map(function (o) {
      var isNew = o.status === 'pending' && !o.__seen;
      var items = (o.items || []).map(function (i) {
        return escapeHtml(i.name) + ' ×' + escapeHtml(i.qty);
      }).join('、');
      return '<div class="order-card' + (isNew ? ' is-new' : '') + '">' +
        '<div class="order-card-top">' +
          '<span class="order-no">#' + o.id + '</span>' +
          '<span class="order-time">' + formatTime(o.created_at) + '</span>' +
        '</div>' +
        '<div class="order-table">' + escapeHtml(o.table_no) + ' 桌 ' +
          '<span class="status-tag ' + statusClass(o.status) + '">' + statusText(o.status) + '</span></div>' +
        '<div class="order-items">' + items + '</div>' +
        (o.note ? '<div class="order-note">备注：' + escapeHtml(o.note) + '</div>' : '') +
        '<div class="order-foot">' +
          '<span class="order-total">' + money(o.total) + '</span>' +
          (o.status === 'pending' ? '<button class="done-btn" type="button" data-done="' + o.id + '">完成</button>' : '') +
        '</div>' +
      '</div>';
    }).join('');
  }

  async function refreshOrders() {
    if (!cloud) return;
    try {
      var res = await cloud.database.from('orders')
        .select('*').order('created_at', { ascending: false }).limit(100);
      if (res.error) throw new Error(res.error.message || '读取失败');
      var rows = res.data || [];

      if (!firstFetchDone) {
        seenIds = new Set(rows.map(function (r) { return r.id; }));
        firstFetchDone = true;
      } else {
        var fresh = rows.filter(function (r) {
          return r.status === 'pending' && !seenIds.has(r.id);
        });
        rows.forEach(function (r) { seenIds.add(r.id); });
        if (fresh.length) alertNewOrders(fresh);
      }
      rows.forEach(function (r) { r.__seen = seenIds.has(r.id) && !isRecent(r); });
      renderOrders(rows);

      var today = new Date().toDateString();
      var todayRows = rows.filter(function (r) { return new Date(r.created_at).toDateString() === today; });
      $('statPending').textContent = rows.filter(function (r) { return r.status === 'pending'; }).length;
      $('statToday').textContent = todayRows.length;
      $('statRevenue').textContent = money(todayRows.filter(function (r) { return r.status !== 'cancelled'; })
        .reduce(function (s, r) { return s + Number(r.total || 0); }, 0));
      $('syncStatus').textContent = '已同步 · ' + new Date().toLocaleTimeString('zh-CN');
    } catch (err) {
      $('syncStatus').textContent = '同步失败：' + (err && err.message ? err.message : '网络异常');
    }
  }

  function isRecent(row) {
    return Date.now() - new Date(row.created_at).getTime() < 30000;
  }

  async function markDone(id) {
    if (!cloud) return;
    var res = await cloud.database.from('orders').update({ status: 'done' }).eq('id', Number(id)).select();
    if (res.error || !res.data || !res.data.length) {
      toast('更新失败' + (res.error ? '：' + res.error.message : ''), true);
    } else {
      toast('订单已完成');
      seenIds.add(Number(id));
      await refreshOrders();
      await renderMyOrder();
    }
  }

  function switchView(view) {
    document.querySelectorAll('.tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });
    $('customerView').classList.toggle('active', view === 'customer');
    $('merchantView').classList.toggle('active', view === 'merchant');
    if (view === 'merchant') {
      newOrderCount = 0;
      $('navBadge').classList.add('hidden');
      refreshOrders();
    }
  }

  function bindEvents() {
    $('menuList').addEventListener('click', function (e) {
      var add = e.target.getAttribute('data-add');
      if (add) changeQty(add, 1);
    });
    $('cartItems').addEventListener('click', function (e) {
      var id = e.target.getAttribute('data-qty');
      if (id) changeQty(id, Number(e.target.getAttribute('data-step')));
    });
    $('clearCartBtn').addEventListener('click', function () { cart = {}; renderCart(); });
    $('submitBtn').addEventListener('click', submitOrder);
    $('dismissOrderBtn').addEventListener('click', function () {
      localStorage.removeItem('orderbell_last_order');
      $('myOrder').classList.add('hidden');
    });
    document.querySelectorAll('.tab').forEach(function (b) {
      b.addEventListener('click', function () { switchView(b.getAttribute('data-view')); });
    });
    $('orderList').addEventListener('click', function (e) {
      var id = e.target.getAttribute('data-done');
      if (id) markDone(id);
    });
    $('enableNotifyBtn').addEventListener('click', async function () {
      if (!('Notification' in window)) { toast('当前浏览器不支持弹窗提醒', true); return; }
      var perm = await Notification.requestPermission();
      if (perm === 'granted') {
        this.textContent = '弹窗提醒已开启';
        toast('已开启，来新订单会弹窗提醒');
        playBeep();
      } else {
        toast('未获得通知权限，可保持商家页面打开听声音', true);
      }
    });
    $('soundToggleBtn').addEventListener('click', function () {
      soundOn = !soundOn;
      this.textContent = soundOn ? '🔔 声音开' : '🔇 声音关';
      if (soundOn) playBeep();
    });
  }

  function boot() {
    bindEvents();
    renderMenu();
    renderCart();
    if (typeof WorkBuddyCloud === 'undefined') {
      $('syncStatus').textContent = '云服务脚本加载失败，请检查网络后刷新';
      toast('云服务脚本加载失败，请检查网络后刷新', true);
      return;
    }
    try {
      cloud = WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: publicConfig.endpoint,
        oauthRelayBaseUrl: publicConfig.oauthRelayBaseUrl,
        publishableKey: publicConfig.publishableKey
      });
    } catch (err) {
      $('syncStatus').textContent = '云服务初始化失败：' + (err && err.message ? err.message : '未知错误');
      return;
    }
    renderMyOrder();
    refreshOrders();
    clearInterval(bizTimer);
    bizTimer = setInterval(function () { refreshOrders(); renderMyOrder(); }, 3000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
