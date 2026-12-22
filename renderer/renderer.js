/* ================================================================
 *  工作助手 — Vue 3 渲染逻辑
 * ================================================================ */
try {

const { createApp, ref, reactive, computed, watch, nextTick, onMounted } = Vue;

createApp({
  setup() {
    /* ---------- 日期 ---------- */
    const selectedDate = ref(todayStr());
    const isToday = computed(() => selectedDate.value === todayStr());
    /**
     * 当前看到的视图类型，决定列表是怎么筛出来的：
     *   today  实时清单：所有还没做完的事（含逾期欠账）
     *   past   那天已经开始了、当时还没做完的事——未完成的任务不会自己消失
     *   future 计划安排在那天的事
     */
    const viewKind = computed(() => {
      if (isToday.value) return 'today';
      return selectedDate.value < todayStr() ? 'past' : 'future';
    });
    /** 用户是否还在「跟随今天」。翻到别的日期后置 false，点回今天恢复 true */
    const followToday = ref(true);

    function todayStr() {
      return fmtDate(new Date());
    }
    function fmtDate(d) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${dd}`;
    }
    function formatDateFull(dateStr) {
      if (!dateStr) return '';
      const [y, m, d] = dateStr.split('-');
      return `${parseInt(m)}月${parseInt(d)}日`;
    }
    function formatWeekday(dateStr) {
      const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      const d = new Date(dateStr + 'T00:00:00');
      return days[d.getDay()];
    }
    function prevDay() {
      followToday.value = false;
      const d = new Date(selectedDate.value + 'T00:00:00');
      d.setDate(d.getDate() - 1);
      selectedDate.value = fmtDate(d);
    }
    function nextDay() {
      followToday.value = false;
      const d = new Date(selectedDate.value + 'T00:00:00');
      d.setDate(d.getDate() + 1);
      selectedDate.value = fmtDate(d);
    }
    function goToday() {
      followToday.value = true;
      if (selectedDate.value !== todayStr()) selectedDate.value = todayStr();
    }

    /** 当前时刻 HH:MM */
    function nowClock() {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }

    /** 'YYYY-MM-DD HH:MM' → { date, clock } */
    function splitDateTime(value) {
      const s = String(value || '');
      return { date: s.slice(0, 10), clock: s.slice(11, 16) };
    }

    /** 显示用时刻：与任务所属日期同天只显示 HH:MM，跨天补 M/D */
    function formatClock(value, refDate) {
      const s = String(value || '');
      if (s.length < 16) return s;
      const date = s.slice(0, 10);
      const clock = s.slice(11, 16);
      if (!refDate || date === refDate) return clock;
      const [, m, d] = date.split('-');
      return `${parseInt(m, 10)}/${parseInt(d, 10)} ${clock}`;
    }

    /* ---------- 计划 ---------- */
    const plans = ref([]);        // 该日期可见的未完成任务（含逾期）
    const donePlans = ref([]);    // 该日期可见的已完成任务（划横线）
    const showPlanModal = ref(false);
    const editingPlan = ref(null);
    const planTitleInput = ref(null);

    const planForm = reactive({
      title: '',
      description: '',
      start_date: todayStr(),
      start_clock: nowClock(),
      end_date: todayStr(),
      end_clock: '',
      script_path: '',
      script_args: '',
      task_type: 'normal',
      monitor_script: '',
      monitor_args: '[]',
      monitor_interval: 30,
      monitor_timeout: 60
    });

    async function loadPlans() {
      const date = selectedDate.value;
      const [active, done] = await Promise.all([
        window.api.getPlans(date),
        window.api.getDonePlans(date)
      ]);
      plans.value = active;
      donePlans.value = done;
    }

    /**
     * 单一列表：未完成在前（逾期 → 进行中 → 无结束时间），已完成在后并划横线。
     * 完成的任务不再被折叠隐藏，「在计划时间内可见」直接体现为划线状态。
     */
    const visiblePlans = computed(() => [...plans.value, ...donePlans.value]);

    function resetForm() {
      const date = selectedDate.value;
      planForm.title = '';
      planForm.description = '';
      planForm.start_date = date;
      planForm.start_clock = nowClock();
      planForm.end_date = date;
      planForm.end_clock = '';
      planForm.script_path = '';
      planForm.script_args = '';
      planForm.task_type = 'normal';
      planForm.monitor_script = '';
      planForm.monitor_args = '[]';
      planForm.monitor_interval = 30;
      planForm.monitor_timeout = 60;
      editingPlan.value = null;
    }

    function openAddModal() {
      resetForm();
      showPlanModal.value = true;
      nextTick(() => {
        if (planTitleInput.value) planTitleInput.value.focus();
      });
    }

    function openEditModal(plan) {
      const start = splitDateTime(plan.start_at);
      const end = splitDateTime(plan.end_at);
      editingPlan.value = plan;
      planForm.title = plan.title;
      planForm.description = plan.description || '';
      planForm.start_date = start.date || plan.plan_date;
      planForm.start_clock = start.clock || '';
      planForm.end_date = end.date || planForm.start_date;
      planForm.end_clock = end.clock || '';
      planForm.script_path = plan.script_path || '';
      planForm.script_args = plan.script_args || '';
      planForm.task_type = plan.task_type || 'normal';
      planForm.monitor_script = plan.monitor_script || '';
      planForm.monitor_args = plan.monitor_args || '[]';
      planForm.monitor_interval = Number(plan.monitor_interval) || 30;
      planForm.monitor_timeout = Number(plan.monitor_timeout) || 60;
      showPlanModal.value = true;
    }

    async function savePlan() {
      if (!planForm.title.trim()) return;

      if (!planForm.start_date || !planForm.start_clock) {
        showToast('请填写开始时间', 'error');
        return;
      }

      const startAt = `${planForm.start_date} ${planForm.start_clock}`;
      let endAt = '';
      if (planForm.end_clock) {
        endAt = `${planForm.end_date || planForm.start_date} ${planForm.end_clock}`;
        if (endAt <= startAt) {
          showToast('结束时间需要晚于开始时间', 'error');
          return;
        }
      }

      if (planForm.task_type === 'monitor') {
        if (!planForm.monitor_script) {
          showToast('请选择 PowerShell 判断脚本', 'error');
          return;
        }
        try {
          const args = JSON.parse(planForm.monitor_args || '[]');
          if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
            throw new Error();
          }
        } catch {
          showToast('监控参数必须是 JSON 字符串数组，例如 []', 'error');
          return;
        }
        if (!Number.isInteger(planForm.monitor_interval) || planForm.monitor_interval < 5 || planForm.monitor_interval > 3600) {
          showToast('检测间隔需要是 5～3600 秒的整数', 'error');
          return;
        }
        if (!Number.isInteger(planForm.monitor_timeout) || planForm.monitor_timeout < 5 || planForm.monitor_timeout > 300) {
          showToast('单次超时需要是 5～300 秒的整数', 'error');
          return;
        }
      }

      const data = {
        title: planForm.title.trim(),
        description: planForm.description.trim(),
        plan_date: planForm.start_date,
        start_at: startAt,
        end_at: endAt,
        script_path: planForm.script_path,
        script_args: planForm.script_args,
        task_type: planForm.task_type,
        monitor_script: planForm.monitor_script,
        monitor_args: planForm.monitor_args || '[]',
        monitor_interval: planForm.monitor_interval,
        monitor_timeout: planForm.monitor_timeout
      };

      const res = editingPlan.value
        ? await window.api.updatePlan(editingPlan.value.id, data)
        : await window.api.addPlan(data);

      // 主进程会校验区间（结束时间必须晚于开始时间），失败时保持弹窗不动
      if (!res || res.success === false) {
        showToast((res && res.msg) || '保存失败，请检查时间', 'error');
        return;
      }

      showToast(
        editingPlan.value
          ? (endAt ? '计划已更新' : '计划已更新（未设结束时间）')
          : (endAt ? '计划已添加' : '计划已添加（未设结束时间）'),
        'success'
      );

      showPlanModal.value = false;
      resetForm();
      await loadPlans();
      await loadStats();
    }

    async function toggleComplete(plan) {
      // 未开始的计划不能勾完成，只能先编辑调整时间
      if (!plan.is_completed && !isPlanStartable(plan)) {
        showToast('计划还没开始，不能标记完成（可编辑调整时间）', 'error');
        return;
      }

      const newVal = !plan.is_completed;
      const res = await window.api.toggleComplete(plan.id, newVal);

      if (!res || res.success === false) {
        showToast((res && res.msg) || '操作失败，请重试', 'error');
        await loadPlans();
        return;
      }

      if (newVal) {
        if (res.lateDays > 0) {
          // 逾期后才补完成：计划结束时间保留，完成日把今天的可见上界撑到当天，
          // 所以今天仍留在列表里（可取消完成），到明天就不在可见区间内了
          showToast(`已完成（比计划晚 ${res.lateDays} 天）· 明天起不再显示`, 'success');
        } else if (!res.hasEnd) {
          showToast(`已完成，完成时间记为 ${String(res.completedAt).slice(11)}`, 'success');
        } else {
          showToast('已完成，保留在列表并划横线', 'success');
        }
      } else {
        showToast('已恢复为待办', 'info');
      }

      await loadPlans();
      await loadStats();
    }

    async function deletePlan(plan) {
      if (!confirm(`确定删除「${plan.title}」？`)) return;
      await window.api.deletePlan(plan.id);
      showToast('已删除', 'info');
      await loadPlans();
      await loadStats();
    }

    /** 当前时刻 'YYYY-MM-DD HH:MM'，与数据库里的时间格式保持一致，可直接字符串比较 */
    function nowDateTime() {
      return `${todayStr()} ${nowClock()}`;
    }

    /**
     * 任务的状态：进行中 / 未开始 / 已逾期 / 已完成。
     *
     * 判定基准**永远是真实当前时刻**，与左上角选中的日期无关。
     * 切换日期只回答「这一天有哪些任务可见」，不参与状态计算——
     * 否则同一个任务会因为翻页而变脸：翻到昨天，今天才逾期的任务显示「进行中」；
     * 翻到明天，还没开始的任务也显示「进行中」；翻回今天又变回去。
     *
     * 逾期只看「开始 ~ 结束」这段计划区间，完成时间不参与判定；
     * 没有结束时间的任务不会逾期，从开始时刻起一直算「进行中」。
     * 已完成优先级最高，永远不会再被判为逾期。
     */
    function planState(plan) {
      if (plan.is_completed) return 'done';
      const ref = nowDateTime();
      // 老数据可能带秒（09:00:00），截到分钟再比，避免同分钟被误判
      const start = String(plan.start_at || '').slice(0, 16);
      const end = String(plan.end_at || '').slice(0, 16);
      if (end && end < ref) return 'overdue';
      if (start && start > ref) return 'upcoming';
      return 'running';
    }

    /** 计划是否已经开始（按真实时刻，与浏览哪一天无关）——没开始的不能勾完成 */
    function isPlanStartable(plan) {
      const start = String(plan.start_at || '').slice(0, 16);
      return !start || start <= nowDateTime();
    }

    /** 勾选框是否可点：已完成的可随时取消；未完成的要等开始时间到了 */
    function canToggle(plan) {
      return !!plan.is_completed || isPlanStartable(plan);
    }

    /** 完成时间比计划结束时间晚了几天（按自然日；按时完成或没设结束时间返回 0） */
    function lateFinishDays(plan) {
      if (!plan.is_completed) return 0;
      const e = String(plan.end_at || '').slice(0, 10);
      const c = String(plan.completed_at || '').slice(0, 10);
      if (!e || !c || c <= e) return 0;
      const d1 = new Date(e + 'T00:00:00');
      const d2 = new Date(c + 'T00:00:00');
      const diff = Math.round((d2 - d1) / 86400000);
      return diff > 0 ? diff : 0;
    }

    function planStateLabel(plan) {
      switch (planState(plan)) {
        case 'overdue': {
          const d = overdueDays(plan);
          return d > 0 ? `逾期 ${d} 天` : '已逾期';
        }
        case 'running':  return plan.task_type === 'monitor' ? '' : '进行中';
        case 'upcoming': return '未开始';
        case 'done': {
          const late = lateFinishDays(plan);
          return late > 0 ? `迟 ${late} 天完成` : '';
        }
        default:         return '';
      }
    }

    /** 逾期了几天：按结束日与**真实今天**算，与查看哪一天无关（当天过期显示 0 天） */
    function overdueDays(plan) {
      const e = String(plan.end_at || '').slice(0, 10);
      if (!e) return 0;
      const d1 = new Date(e + 'T00:00:00');
      const d2 = new Date(todayStr() + 'T00:00:00');
      const diff = Math.round((d2 - d1) / 86400000);
      return diff > 0 ? diff : 0;
    }

    /** 持续型任务（跨天的区间任务，或没有结束时间的长期任务），才需要进度徽标 */
    function isRangeTask(plan) {
      const s = String(plan.start_at || '').slice(0, 10);
      const e = String(plan.end_at || '').slice(0, 10);
      if (!s) return false;
      return e ? s !== e : true;
    }

    /**
     * 已进行到第几天（1 起算）。
     * 基准是**真实今天**，不是查看的日期——进度不该因为翻页而回退。
     */
    function dayIndex(plan) {
      const s = String(plan.start_at || '').slice(0, 10);
      const ref = todayStr();
      if (!s || s >= ref) return 1;
      const d1 = new Date(s + 'T00:00:00');
      const d2 = new Date(ref + 'T00:00:00');
      return Math.round((d2 - d1) / 86400000) + 1;
    }

    /** 区间任务的总天数（首尾都算）；没有结束时间返回 0 */
    function rangeTotalDays(plan) {
      const s = String(plan.start_at || '').slice(0, 10);
      const e = String(plan.end_at || '').slice(0, 10);
      if (!s || !e || e < s) return 0;
      const d1 = new Date(s + 'T00:00:00');
      const d2 = new Date(e + 'T00:00:00');
      return Math.round((d2 - d1) / 86400000) + 1;
    }

    /**
     * 跨天区间任务的进度徽标：「第 N/M 天」。
     * 有终止日就天然有上限，进度感比单纯数天数强得多。
     */
    function rangeProgress(plan) {
      if (plan.task_type === 'monitor') return '';
      // 逾期看逾期天数、已完成看完成时间、未开始还没进度可播报，三者都不显示
      const st = planState(plan);
      if (st === 'overdue' || st === 'done' || st === 'upcoming') return '';
      if (!isRangeTask(plan)) return '';

      const total = rangeTotalDays(plan);
      if (total < 2) return '';

      const n = Math.min(dayIndex(plan), total);
      return `第 ${n}/${total} 天`;
    }

    /**
     * 无结束时间长期任务的「搁置」徽标。
     * 这类任务没有终点，天数会无限增长，「第 200 天」既占宽度又没信息量，
     * 所以 6 天内不打扰，之后按 天 → 月 → 年 粗化，数值始终有界。
     */
    function staleText(plan) {
      if (plan.task_type === 'monitor') return '';
      const st = planState(plan);
      if (st === 'overdue' || st === 'done' || st === 'upcoming') return '';
      if (!isRangeTask(plan)) return '';
      if (String(plan.end_at || '').trim() !== '') return '';

      const n = dayIndex(plan);
      if (n <= 6) return '';
      if (n < 30) return `搁置 ${n} 天`;
      if (n < 365) return `搁置 ${Math.floor(n / 30)} 个月`;
      return `搁置 ${Math.floor(n / 365)} 年`;
    }

    function monitorStatusLabel(plan) {
      if (plan.task_type !== 'monitor') return '';
      if (plan.is_completed && plan.monitor_triggered_at) return '已触发';
      if (plan.monitor_paused) return '已暂停';
      if (plan.monitor_status === 'running') return '检测中';
      if (plan.monitor_status === 'error') return '监控异常';
      if (planState(plan) === 'upcoming') return '等待开始';
      if (planState(plan) === 'overdue') return '监控截止';
      return '监控中';
    }

    function monitorStatusClass(plan) {
      if (plan.monitor_status === 'error') return 'monitor monitor-error';
      if (plan.is_completed && plan.monitor_triggered_at) return 'monitor monitor-success';
      return 'monitor';
    }

    function extractScriptName(scriptPath) {
      if (!scriptPath) return '';
      const parts = scriptPath.replace(/\\/g, '/').split('/');
      return parts[parts.length - 1];
    }

    /** 完成时刻的展示文案：与查看日同天只显示 HH:MM，跨天补 M/D */
    function completedAtText(plan) {
      const s = String(plan.completed_at || '');
      if (s.length < 16) return '';
      return formatClock(s, selectedDate.value);
    }

    /* ---------- 统计 ---------- */
    const stats = reactive({ total: 0, todayTotal: 0, todayDone: 0, overdue: 0 });

    async function loadStats() {
      const s = await window.api.getStats(todayStr());
      Object.assign(stats, s);
    }

    /* ---------- 版本信息 ---------- */
    const appInfo = reactive({
      version: '',
      buildTime: '',
      gitCommit: null,
      gitBranch: null,
      gitDirty: null,
      electron: '',
      packaged: false
    });

    const appInfoTitle = computed(() => {
      const parts = [`版本 v${appInfo.version || '未知'}`];
      if (appInfo.buildTime) parts.push(`构建于 ${appInfo.buildTime}`);
      if (appInfo.gitCommit) {
        parts.push(`提交 ${appInfo.gitCommit}${appInfo.gitBranch ? '@' + appInfo.gitBranch : ''}`);
      }
      if (!appInfo.packaged) parts.push('开发模式');
      return parts.join(' · ');
    });

    function formatBuildTime(value) {
      const s = String(value || '');
      return s.length >= 16 ? s.slice(0, 16) : s;
    }

    async function loadAppInfo() {
      const info = await window.api.getAppInfo();
      Object.assign(appInfo, info);
      if (info.version) document.title = `工作助手 v${info.version}`;
    }

    /* ---------- 版本更新 ---------- */
    const updateChannels = ['stable', 'dev'];
    const updateInfo = reactive({
      base: '',
      appId: 'work-assistant',
      current: '',
      channel: 'stable'
    });
    const updateChannel = ref('stable');
    const updateAvailableVersion = ref('');
    const updateLatest = ref(null);
    const mutedVersion = ref('');
    const updateChecking = ref(false);
    const updateStatusText = ref('');
    const updateStatusTone = ref('');

    const showUpdateModal = ref(false);
    const updateDialog = reactive({
      latest: null,
      downloading: false,
      progressVisible: false,
      progressState: '',
      progress: { received: 0, total: 0, pct: 0 },
      detail: '',
      result: '',
      resultTone: '',
      downloaded: null,
      installed: false
    });
    let switchingUpdateChannel = null;

    function updateChannelLabel(ch) {
      return ch === 'dev' ? '开发版' : '正式版';
    }

    function fmtBytes(n) {
      const bytes = Number(n) || 0;
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
      return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    function formatPublishedAt(ts) {
      if (!ts) return '';
      const d = new Date(Number(ts));
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    const updateMetaText = computed(() => {
      const latest = updateDialog.latest;
      if (!latest) return '';
      const parts = [updateChannelLabel(latest.channel), latest.platform, latest.arch, fmtBytes(latest.size)];
      const published = formatPublishedAt(latest.publishedAt);
      if (published) parts.push(`发布于 ${published}`);
      return parts.filter(Boolean).join(' · ');
    });

    const updatePrimaryText = computed(() => {
      if (updateDialog.downloading) return '下载中…';
      if (updateDialog.downloaded) {
        return updateDialog.installed ? '再次打开安装程序' : '打开安装程序';
      }
      if (updateDialog.resultTone === 'err') return '重试下载';
      return '下载并安装';
    });

    async function loadUpdateInfo() {
      try {
        const info = await window.api.getUpdateInfo();
        updateInfo.base = info.base || '';
        updateInfo.appId = info.appId || 'work-assistant';
        updateInfo.current = info.current || '';
        updateChannel.value = info.channel || 'stable';
      } catch { /* 更新信息读不到不影响主流程 */ }
      try {
        mutedVersion.value = (await window.api.getMutedVersion()) || '';
      } catch { /* 读不到按未忽略处理 */ }
    }

    function applyUpdateChannel(ch) {
      updateChannel.value = ch === 'dev' ? 'dev' : 'stable';
      updateAvailableVersion.value = '';
      updateLatest.value = null;
      updateStatusText.value = '';
      updateStatusTone.value = '';
    }

    function resetUpdateDialog(latest) {
      updateDialog.latest = latest || null;
      updateDialog.downloading = false;
      updateDialog.progressVisible = false;
      updateDialog.progressState = '';
      updateDialog.progress.received = 0;
      updateDialog.progress.total = 0;
      updateDialog.progress.pct = 0;
      updateDialog.detail = '';
      updateDialog.result = '';
      updateDialog.resultTone = '';
      updateDialog.downloaded = null;
      updateDialog.installed = false;
    }

    function promptUpdateDialog(latest) {
      const target = latest || updateLatest.value || (updateAvailableVersion.value ? { version: updateAvailableVersion.value } : null);
      if (!target || !target.version) return;
      if (showUpdateModal.value && updateDialog.latest && updateDialog.latest.version === target.version) return;
      updateLatest.value = target;
      resetUpdateDialog(target);
      showUpdateModal.value = true;
    }

    function closeUpdateModal() {
      if (updateDialog.downloading) {
        window.api.cancelUpdateDownload().catch(() => {});
      }
      showUpdateModal.value = false;
    }

    async function checkUpdates({ silent = false } = {}) {
      if (updateChecking.value) return;
      updateChecking.value = true;
      if (!silent) {
        updateStatusText.value = '检查更新中…';
        updateStatusTone.value = '';
      }

      let r;
      try {
        r = await window.api.checkUpdate();
      } catch (e) {
        r = { ok: false, error: (e && e.message) || String(e) };
      } finally {
        updateChecking.value = false;
      }

      if (!r || !r.ok) {
        updateStatusText.value = `检查失败：${(r && r.error) || '未知错误'}`;
        updateStatusTone.value = 'err';
        if (!silent) showToast(`检查更新失败：${(r && r.error) || '未知错误'}`, 'error');
        return;
      }

      if (!r.updateAvailable || !r.latest) {
        updateAvailableVersion.value = '';
        updateLatest.value = null;
        updateStatusText.value = `已是最新版本 v${appInfo.version}`;
        updateStatusTone.value = 'ok';
        if (!silent) showToast(`已是最新版本 v${appInfo.version}`, 'success');
        return;
      }

      const latest = r.latest;
      updateLatest.value = latest;
      updateAvailableVersion.value = latest.version;
      updateStatusText.value = `发现新版本 v${latest.version}`;
      updateStatusTone.value = 'ok';

      if (silent) {
        if (mutedVersion.value && mutedVersion.value === latest.version) {
          if (!document.hidden) showToast(`发现新版本 v${latest.version}（本版本已忽略提醒）`, 'info');
          return;
        }
        // 收在托盘里时不强弹窗口，等用户打开界面再看到「可更新」提示
        if (document.hidden) return;
      }
      promptUpdateDialog(latest);
    }

    async function switchUpdateChannel(ch) {
      if (!ch || ch === updateChannel.value) return;
      switchingUpdateChannel = ch;
      try {
        const r = await window.api.setUpdateChannel(ch);
        if (!r || !r.ok) {
          showToast('切换渠道失败：' + ((r && r.error) || '未知错误'), 'error');
          return;
        }
        applyUpdateChannel(r.channel);
        showToast(`已切换到${updateChannelLabel(r.channel)}渠道，正在检查更新…`, 'info');
        await checkUpdates({ silent: true });
      } finally {
        switchingUpdateChannel = null;
      }
    }

    function openUpdateFromBadge() {
      if (updateLatest.value) promptUpdateDialog();
      else checkUpdates({ silent: false });
    }

    async function skipUpdateVersion() {
      const latest = updateDialog.latest;
      if (!latest || !latest.version) return;
      try {
        mutedVersion.value = await window.api.muteVersion(latest.version);
        showToast(`已跳过 v${latest.version}，出现更新的版本时还会提示`, 'info');
      } catch { /* 落盘失败只影响下次是否再弹 */ }
      showUpdateModal.value = false;
    }

    async function revealUpdate() {
      if (updateDialog.downloaded && updateDialog.downloaded.filePath) {
        await window.api.revealUpdate(updateDialog.downloaded.filePath);
      }
    }

    async function runInstallUpdate() {
      const filePath = updateDialog.downloaded && updateDialog.downloaded.filePath;
      if (!filePath) return;
      updateDialog.detail = `已下载 ${fmtBytes(updateDialog.downloaded.size)}，正在唤起安装程序…`;
      let opened;
      try {
        opened = await window.api.installUpdate(filePath);
      } catch (e) {
        opened = { ok: false, error: (e && e.message) || String(e) };
      }
      if (opened && opened.ok) {
        updateDialog.installed = true;
        updateDialog.result = '安装程序已打开，请按提示完成安装。安装完成后重新启动本程序即可。';
        updateDialog.resultTone = 'ok';
        updateAvailableVersion.value = '';
      } else {
        updateDialog.progressState = 'fail';
        updateDialog.result = ((opened && opened.error) || '无法打开安装程序') + ' 可点「打开所在文件夹」手动运行。';
        updateDialog.resultTone = 'err';
      }
    }

    async function downloadAndInstallUpdate() {
      if (updateDialog.downloading) return;
      if (updateDialog.downloaded) return await runInstallUpdate();
      const latest = updateDialog.latest;
      if (!latest) return;

      updateDialog.downloading = true;
      updateDialog.progressVisible = true;
      updateDialog.progressState = '';
      updateDialog.progress.received = 0;
      updateDialog.progress.total = 0;
      updateDialog.progress.pct = 0;
      updateDialog.detail = '开始下载…';
      updateDialog.result = '';
      updateDialog.resultTone = '';

      // Vue reactive 对象是 Proxy，无法通过 IPC structured clone；只传主进程需要的纯字段
      const payload = {
        version: String(latest.version || ''),
        channel: String(latest.channel || ''),
        platform: String(latest.platform || ''),
        arch: String(latest.arch || ''),
        format: String(latest.format || ''),
        fileName: String(latest.fileName || ''),
        size: Number(latest.size) || 0,
        sha256: String(latest.sha256 || ''),
        downloadUrl: String(latest.downloadUrl || '')
      };

      let res;
      try {
        res = await window.api.downloadUpdate(payload);
      } catch (e) {
        res = { ok: false, error: (e && e.message) || String(e) };
      }
      updateDialog.downloading = false;

      if (!res || !res.ok) {
        updateDialog.progressState = 'fail';
        updateDialog.progress.pct = 0;
        updateDialog.detail = '下载失败';
        updateDialog.result = (res && res.error) || '下载失败';
        updateDialog.resultTone = 'err';
        return;
      }

      updateDialog.downloaded = res;
      updateDialog.progressState = 'done';
      updateDialog.progress.pct = 100;
      updateDialog.progress.total = res.size || updateDialog.progress.total;
      updateDialog.progress.received = res.size || updateDialog.progress.received;
      updateDialog.detail = `已下载 ${fmtBytes(res.size)}`;
      await runInstallUpdate();
    }

    /* ---------- Python 脚本 ---------- */
    const showScriptModal = ref(false);
    const scriptModalType = ref('script');
    const scriptModalTitle = ref('');
    const scriptOutputLines = ref([]);
    const scriptRunning = ref(false);
    const scriptResult = ref(null);
    const runningScriptId = ref(null);
    const scriptOutputEl = ref(null);

    const scriptResultClass = computed(() => {
      if (scriptRunning.value) return 'running';
      if (scriptResult.value === null) return '';
      return scriptResult.value ? 'ok' : 'err';
    });

    const scriptStatusText = computed(() => {
      if (scriptRunning.value) return '执行中...';
      if (scriptModalType.value === 'monitor') {
        if (scriptResult.value === null) return '监控检测中...';
        return scriptResult.value ? '✓ 最近一次检测正常' : '✗ 最近一次检测异常';
      }
      if (scriptResult.value === null) return '';
      return scriptResult.value ? '✓ 执行完成' : '✗ 执行失败';
    });

    async function executeScript(plan) {
      if (!plan.script_path) return;

      runningScriptId.value = plan.id;
      scriptModalType.value = 'script';
      scriptModalTitle.value = extractScriptName(plan.script_path);
      scriptOutputLines.value = [];
      scriptRunning.value = true;
      scriptResult.value = null;
      showScriptModal.value = true;

      scriptOutputLines.value.push({ text: `> python ${extractScriptName(plan.script_path)} ${plan.script_args || ''}`, type: 'info' });

      const result = await window.api.runScript(plan.script_path, plan.script_args || '');

      scriptRunning.value = false;
      scriptResult.value = result.success;
      runningScriptId.value = null;

      if (!result.success && result.error) {
        scriptOutputLines.value.push({ text: result.error, type: 'stderr' });
      }
      if (result.output) {
        const lines = result.output.split('\n').filter(l => l.length > 0);
        for (const line of lines) {
          scriptOutputLines.value.push({ text: line, type: 'stdout' });
        }
      }

      scriptOutputLines.value.push({
        text: result.success ? `--- 执行完成 (exit code: ${result.code}) ---` : `--- 执行失败 (exit code: ${result.code}) ---`,
        type: 'info'
      });
    }

    function closeScriptModal() {
      showScriptModal.value = false;
      scriptModalType.value = 'script';
      scriptOutputLines.value = [];
      scriptResult.value = null;
    }

    function showScriptDetail(plan) {
      // 点击 Python 脚本标签时，打开编辑
      openEditModal(plan);
    }

    function showMonitorDetail(plan) {
      scriptModalType.value = 'monitor';
      scriptModalTitle.value = extractScriptName(plan.monitor_script) || plan.title;
      scriptOutputLines.value = [
        { text: `脚本：${plan.monitor_script}`, type: 'info' },
        { text: `参数：${plan.monitor_args || '[]'}`, type: 'info' },
        { text: `检测间隔：${plan.monitor_interval || 30} 秒 · 单次超时：${plan.monitor_timeout || 60} 秒`, type: 'info' },
        { text: `最近检测：${plan.monitor_last_check_at || '暂无'}`, type: 'info' },
        {
          text: plan.monitor_last_message || '暂无脚本输出',
          type: plan.monitor_status === 'error' ? 'stderr' : 'stdout'
        }
      ];
      scriptRunning.value = false;
      scriptResult.value = plan.monitor_status === 'error'
        ? false
        : plan.monitor_status === 'running' ? null : true;
      showScriptModal.value = true;
    }

    async function browseScript() {
      const path = await window.api.browseScript();
      if (path) planForm.script_path = path;
    }

    const checkingMonitorId = ref(null);

    async function browseMonitorScript() {
      const path = await window.api.browseMonitorScript();
      if (path) planForm.monitor_script = path;
    }

    async function runMonitorNow(plan) {
      if (checkingMonitorId.value !== null || plan.monitor_status === 'running') return;
      checkingMonitorId.value = plan.id;
      let executionFailed = false;
      try {
        const result = await window.api.checkMonitorNow(plan.id);
        executionFailed = !!result && result.success === false && !result.reason;
        if (!result || result.success === false) {
          showToast((result && (result.msg || result.message)) || '检测失败', 'error');
        } else {
          showToast(result.matched ? '监控条件已满足' : (result.message || '检测完成，条件尚未满足'), result.matched ? 'success' : 'info');
        }
      } finally {
        checkingMonitorId.value = null;
      }
      await loadPlans();
      await loadStats();
      const current = [...plans.value, ...donePlans.value].find(item => item.id === plan.id);
      if (executionFailed && current) showMonitorDetail(current);
    }

    async function toggleMonitorPaused(plan) {
      const paused = !plan.monitor_paused;
      const result = await window.api.setMonitorPaused(plan.id, paused);
      if (!result || result.success === false) {
        showToast((result && result.msg) || '监控状态更新失败', 'error');
        return;
      }
      showToast(paused ? '监控已暂停' : '监控已恢复', 'info');
      await loadPlans();
    }

    /* ---------- 通知设置 ---------- */
    const showSettingsModal = ref(false);
    const testingNotify = ref(false);
    const testResult = ref(null);
    const testingSystemNotify = ref(false);
    const systemTestResult = ref(null);

    const settings = reactive({
      wx_openid: '',
      wx_notify_url: '',
      notify_before: 120,
      // 到期提醒的桌面系统通知
      sys_notify_enabled: true,
      sys_notify_available: true,
      // 常驻与启动
      close_to_tray: true,
      auto_launch: false,
      auto_launch_hidden: true,
      tray_available: true
    });

    const settingsForm = reactive({
      wx_openid: '',
      wx_notify_url: '',
      notify_before: 120,
      sys_notify_enabled: true,
      close_to_tray: true,
      auto_launch: false,
      auto_launch_hidden: true
    });

    /** 提前量的人话描述：120 → 「2 小时」 */
    const notifyLeadText = computed(() => {
      const min = Number(settings.notify_before) || 120;
      if (min % 60 === 0) return `${min / 60} 小时`;
      return `${min} 分钟`;
    });

    /** 已启用的提醒渠道：微信 / 桌面 */
    const notifyChannelsText = computed(() => {
      const list = [];
      if (settings.wx_openid) list.push('微信');
      if (settings.sys_notify_enabled) list.push('桌面');
      return list.join(' + ');
    });

    const notifyActive = computed(() => !!notifyChannelsText.value);

    const notifyStatusText = computed(() => {
      if (!notifyActive.value) return '';
      return `已连通 · 提前 ${notifyLeadText.value} 提醒（${notifyChannelsText.value}）`;
    });

    async function loadSettings() {
      const s = await window.api.getSettings();
      Object.assign(settings, s);
    }

    function openSettings() {
      settingsForm.wx_openid = settings.wx_openid;
      settingsForm.wx_notify_url = settings.wx_notify_url;
      settingsForm.notify_before = settings.notify_before;
      settingsForm.sys_notify_enabled = settings.sys_notify_enabled;
      settingsForm.close_to_tray = settings.close_to_tray;
      settingsForm.auto_launch = settings.auto_launch;
      settingsForm.auto_launch_hidden = settings.auto_launch_hidden;
      testResult.value = null;
      systemTestResult.value = null;
      showSettingsModal.value = true;
    }

    /**
     * 保存设置：
     *   通知与关窗行为 → saveSettings（写库，立即生效）
     *   开机自启 → setAutoLaunch（写系统注册表，可能失败）
     * 两者分开，是为了自启失败时能单独提示，而不是把整次保存判成失败。
     */
    async function saveSettings() {
      const payload = {
        wx_openid: settingsForm.wx_openid.trim(),
        wx_notify_url: settingsForm.wx_notify_url.trim(),
        notify_before: settingsForm.notify_before,
        sys_notify_enabled: settingsForm.sys_notify_enabled,
        close_to_tray: settingsForm.close_to_tray
      };
      await window.api.saveSettings(payload);
      Object.assign(settings, {
        wx_openid: payload.wx_openid,
        wx_notify_url: payload.wx_notify_url,
        notify_before: payload.notify_before,
        sys_notify_enabled: payload.sys_notify_enabled,
        close_to_tray: payload.close_to_tray
      });

      const res = await window.api.setAutoLaunch(
        settingsForm.auto_launch,
        settingsForm.auto_launch_hidden
      );

      if (!res || res.success === false) {
        // 保持弹窗不动，让用户能重试或复制失败原因
        Object.assign(settings, {
          auto_launch: settingsForm.auto_launch,
          auto_launch_hidden: settingsForm.auto_launch_hidden
        });
        showToast(`其余设置已保存；开机自启没成功：${(res && res.msg) || '未知原因'}`, 'error');
        return;
      }

      Object.assign(settings, {
        auto_launch: res.enabled,
        auto_launch_hidden: res.hidden
      });
      settingsForm.auto_launch = res.enabled;
      settingsForm.auto_launch_hidden = res.hidden;

      showSettingsModal.value = false;
      showToast('设置已保存', 'success');
    }

    async function testSystemNotify() {
      testingSystemNotify.value = true;
      systemTestResult.value = null;
      const result = await window.api.testSystemNotify();
      systemTestResult.value = {
        success: !!result.success,
        msg: result.success ? '已提交，请查看 Windows 右下角通知' : (result.msg || '系统通知提交失败')
      };
      testingSystemNotify.value = false;
    }

    async function testNotify() {
      testingNotify.value = true;
      testResult.value = null;
      // 先保存当前填写的，再测试
      if (settingsForm.wx_openid.trim()) {
        await window.api.saveSettings({
          wx_openid: settingsForm.wx_openid.trim(),
          wx_notify_url: settingsForm.wx_notify_url.trim(),
          notify_before: settingsForm.notify_before
        });
        Object.assign(settings, {
          wx_openid: settingsForm.wx_openid.trim(),
          wx_notify_url: settingsForm.wx_notify_url.trim(),
          notify_before: settingsForm.notify_before
        });
      }
      const result = await window.api.testNotify();
      testResult.value = result;
      testingNotify.value = false;
    }

    /* ---------- Toast ---------- */
    const toast = reactive({ show: false, message: '', type: 'info' });
    let toastTimer = null;

    function showToast(msg, type = 'info') {
      toast.message = msg;
      toast.type = type;
      toast.show = true;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.show = false; }, 2500);
    }

    /* ---------- Watch ---------- */
    watch(selectedDate, async () => {
      await loadPlans();
      await loadStats();
    });

    // 还没填结束时间时，结束日期自动跟随开始日期
    watch(() => planForm.start_date, (val) => {
      if (!planForm.end_clock) planForm.end_date = val;
    });

    /* ---------- 生命周期 ---------- */
    onMounted(async () => {
      await loadPlans();
      await loadStats();
      await loadSettings();
      await loadAppInfo();
      await loadUpdateInfo();

      window.api.onUpdateProgress((p) => {
        if (!updateDialog.downloading) return;
        const pct = Math.max(0, Math.min(100, Math.round(Number(p && p.pct) || 0)));
        const received = Number(p && p.received) || 0;
        const total = Number(p && p.total) || 0;
        updateDialog.progress.received = received;
        updateDialog.progress.total = total;
        updateDialog.progress.pct = pct;
        updateDialog.detail = '下载中 ' + fmtBytes(received) + (total ? ' / ' + fmtBytes(total) : '');
      });

      window.api.onUpdateAvailable((r) => {
        const latest = r && r.latest;
        if (!latest || !latest.version) return;
        updateLatest.value = latest;
        updateAvailableVersion.value = latest.version;
        updateStatusText.value = `发现新版本 v${latest.version}`;
        updateStatusTone.value = 'ok';
        if (mutedVersion.value && mutedVersion.value === latest.version) {
          if (!document.hidden) showToast(`发现新版本 v${latest.version}（本版本已忽略提醒）`, 'info');
          return;
        }
        if (document.hidden) return;
        promptUpdateDialog(latest);
      });

      window.api.onUpdateChannel((ch) => {
        if (!ch || ch === switchingUpdateChannel || ch === updateChannel.value) return;
        applyUpdateChannel(ch);
        showToast(`已切换到${updateChannelLabel(ch)}渠道，正在检查更新…`, 'info');
        checkUpdates({ silent: true });
      });

      window.api.onUpdateCheckRequest(() => {
        checkUpdates({ silent: false });
      });

      // 脚本输出监听（只注册一次）
      window.api.onScriptOutput((data) => {
        const lines = data.data.split('\n').filter(l => l.length > 0);
        for (const line of lines) {
          scriptOutputLines.value.push({ text: line, type: data.type });
        }
        nextTick(() => {
          if (scriptOutputEl.value) {
            scriptOutputEl.value.scrollTop = scriptOutputEl.value.scrollHeight;
          }
        });
      });

      window.api.onMonitorEvent((data) => {
        if (data.type === 'triggered') {
          showToast(
            data.notified ? `监控完成：${data.title}` : `监控完成：${data.title}，但系统通知提交失败`,
            data.notified ? 'success' : 'error'
          );
        }
        loadPlans();
        loadStats();
      });

      // 通知事件监听
      window.api.onNotify((data) => {
        if (data.type === 'sent') {
          const ch = data.channels || {};
          const via = [];
          if (ch.wx) via.push('微信');
          if (ch.system) via.push('桌面');
          showToast(`已提醒（${via.join(' + ') || '微信'}）：${data.title}`, 'success');
          loadPlans();  // 刷新列表（notified 状态变了）
        } else if (data.type === 'focused') {
          // 点了系统通知：回到今天并刷新列表
          goToday();
          loadPlans();
          loadStats();
        }
      });

      // 托盘右键「新建计划」：主进程已把窗口唤起来，这里补上弹窗
      window.api.onOpenAddPlan(() => {
        goToday();          // 上次可能停在历史日期，新建默认应该落在今天
        openAddModal();
      });

      /*
       * 窗口被收进托盘后 document.hidden 会变 true。
       * 隐藏时跳过轮询（一天几百次空查询没必要跑），
       * 恢复可见时立刻补一次，避免看到过期列表。
       */
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          loadPlans();
          loadStats();
        }
      });

      // 每分钟对一次时间：过了结束时刻的任务会从「进行中」变成「已逾期」；
      // 跨过午夜停留在「今天」时自动跟到新的一天
      setInterval(() => {
        if (document.hidden) return;
        if (followToday.value && selectedDate.value !== todayStr()) {
          selectedDate.value = todayStr();   // watch 里会重新加载
          return;
        }
        loadPlans();
        loadStats();
      }, 60 * 1000);
    });

    /* ---------- 返回 ---------- */
    return {
      selectedDate, isToday, viewKind,
      formatDateFull, formatWeekday, prevDay, nextDay, goToday, formatClock, nowClock,
      plans, donePlans, visiblePlans,
      showPlanModal, editingPlan, planForm, planTitleInput,
      openAddModal, openEditModal, savePlan, toggleComplete, deletePlan,
      planState, planStateLabel, dayIndex, isRangeTask, extractScriptName,
      monitorStatusLabel, monitorStatusClass,
      rangeTotalDays, rangeProgress, staleText,
      isPlanStartable, canToggle, lateFinishDays, completedAtText,
      stats,      appInfo, appInfoTitle, formatBuildTime,
      updateChannels, updateInfo, updateChannel, updateAvailableVersion, updateChecking,
      updateStatusText, updateStatusTone, showUpdateModal, updateDialog,
      updateMetaText, updatePrimaryText, updateChannelLabel,
      switchUpdateChannel, checkUpdates, openUpdateFromBadge, promptUpdateDialog,
      closeUpdateModal, skipUpdateVersion, revealUpdate, downloadAndInstallUpdate,
      showScriptModal, scriptModalType, scriptModalTitle, scriptOutputLines, scriptRunning,
      scriptResult, scriptResultClass, scriptStatusText, runningScriptId, scriptOutputEl,
      executeScript, closeScriptModal, showScriptDetail, showMonitorDetail, browseScript,
      checkingMonitorId, browseMonitorScript, runMonitorNow, toggleMonitorPaused,
      showSettingsModal, settings, settingsForm, testingNotify, testResult,
      testingSystemNotify, systemTestResult, testSystemNotify,
      openSettings, saveSettings, testNotify, notifyLeadText, notifyChannelsText, notifyActive, notifyStatusText,
      toast
    };
  }
}).mount('#app');

} catch(e) {
  var d = document.createElement('div');
  d.style.cssText = 'position:fixed;top:0;left:0;right:0;padding:16px;background:#400;color:#f88;font:13px monospace;z-index:99999;white-space:pre-wrap;';
  d.textContent = '[Vue App Error]\n' + e.message + '\n\n' + (e.stack || '');
  document.body.appendChild(d);
}
