import { type FormEvent, useEffect, useMemo, useState } from "react";
import { createTask as createTaskApi, generateAgentPlan, getAgentStatus, getApiHealth, getAuthStatus, listEvents, listProjects, listTasks, login as loginApi, logout as logoutApi, setupOwner as setupOwnerApi, updateTaskBrief, updateTaskStatus, type ApiAgentPlan, type ApiAgentStatus, type ApiBriefVersion, type ApiEvent, type ApiProject, type ApiTask, type ApiTaskBrief, type ApiTaskStatus } from "./lib/api";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Command,
  Compass,
  Cpu,
  Download,
  FileText,
  Filter,
  FolderKanban,
  Gauge,
  Github,
  Layers3,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  MoreHorizontal,
  Paperclip,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Target,
  WandSparkles,
  Workflow,
  X,
  Zap,
} from "lucide-react";

type View = "home" | "workspace";
type Page = "overview" | "projects" | "agents" | "modules" | "history";
type TaskStatus = "В очереди" | "В работе" | "Готово";

type Task = {
  id: string;
  title: string;
  detail: string;
  status: TaskStatus;
  category: string;
  time: string;
  apiStatus?: ApiTaskStatus;
  projectId?: string;
  plan?: ApiTask["plan"];
  brief?: ApiTaskBrief;
  briefVersions?: ApiBriefVersion[];
  agentPlan?: ApiAgentPlan;
};

function mapApiTask(task: ApiTask): Task {
  const statusLabels: Record<ApiTaskStatus, TaskStatus> = {
    queued: "В очереди",
    in_progress: "В работе",
    completed: "Готово",
  };
  return {
    id: task.id,
    title: task.title,
    detail: task.description || task.detail || "Создана в NEXUS Core",
    status: statusLabels[task.status],
    apiStatus: task.status,
    projectId: task.projectId,
    category: task.category,
    time: new Date(task.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }),
    plan: task.plan,
    brief: task.brief,
    briefVersions: task.briefVersions || [{
      version: 1,
      ...task.brief,
      createdAt: task.createdAt,
      createdBy: null,
    }],
    agentPlan: task.agentPlan,
  };
}

function describeEvent(event: ApiEvent): string {
  if (event.type === "task.created") return "Задача добавлена в рабочий поток";
  if (event.type === "task.started") return "Задача переведена в работу";
  if (event.type === "task.completed") return "Задача отмечена выполненной";
  if (event.type === "task.status_changed") return "Статус изменён: " + (event.from || "—") + " → " + (event.to || "—");
  if (event.type === "task.brief_updated") return "Бриф обновлён · версия " + (event.briefVersion || "новая");
  if (event.type === "agent.plan.generated") return "Task Architect сформировал ИИ-план";
  return "Событие рабочего пространства";
}

const modules = [
  { icon: Compass, name: "Исследователь", detail: "Рынок, источники, сравнения и выводы", tint: "lavender", state: "Готов к подключению" },
  { icon: Blocks, name: "Конструктор", detail: "Сайты, интерфейсы, приложения и прототипы", tint: "blue", state: "Готов к подключению" },
  { icon: FileText, name: "Документы", detail: "Тексты, таблицы, презентации и отчёты", tint: "mint", state: "В разработке" },
  { icon: Workflow, name: "Автоматизация", detail: "Повторяемые процессы и интеграции", tint: "orange", state: "В планах" },
];

const pageCopy: Record<Page, { title: string; subtitle: string }> = {
  overview: { title: "Рабочее пространство", subtitle: "Всё, что нужно для движения от задачи к результату." },
  projects: { title: "Проекты", subtitle: "Большие цели, разбитые на управляемые рабочие потоки." },
  agents: { title: "ИИ-агенты", subtitle: "Специализированные помощники, которые превращают задачи в проверяемые планы." },
  modules: { title: "Модули", subtitle: "Специализированные инструменты внутри единой системы." },
  history: { title: "История", subtitle: "Действия, решения и результаты — без потери контекста." },
};

function Brand({ light = false }: { light?: boolean }) {
  return (
    <div className={`brand ${light ? "brand-light" : ""}`}>
      <span className="brand-mark"><span /><span /><span /><span /></span>
      <span className="brand-word">NEXUS<span className="brand-period">.</span></span>
    </div>
  );
}

function Home({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="site-shell">
      <header className="site-header">
        <a className="brand-link" href="#top" aria-label="NEXUS — главная"><Brand /></a>
        <nav className="site-nav" aria-label="Главная навигация">
          <a href="#how">Как работает</a>
          <a href="#modules">Возможности</a>
          <a href="#principles">Подход</a>
        </nav>
        <div className="header-actions">
          <button className="button button-quiet header-login" onClick={onOpen}>Войти</button>
          <button className="button button-dark header-cta" onClick={onOpen}>Открыть NEXUS <ArrowUpRight size={15} /></button>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-dot" /> НОВЫЙ ПОДХОД К РАБОТЕ С ИИ</div>
            <h1>Меньше переключений.<br /><span>Больше сделанного.</span></h1>
            <p className="hero-lead">NEXUS превращает разрозненные задачи в понятный процесс: планирует работу, подключает нужные инструменты и собирает результат в одном месте.</p>
            <div className="hero-actions">
              <button className="button button-primary button-large" onClick={onOpen}>Попробовать рабочее пространство <ArrowRight size={17} /></button>
              <a className="text-link" href="#how">Посмотреть принцип работы <ArrowDownRight size={16} /></a>
            </div>
            <div className="hero-proof">
              <div className="proof-avatars"><span>А</span><span>Д</span><span>К</span></div>
              <span>Одна задача. Единый рабочий процесс.</span>
            </div>
          </div>
          <div className="hero-visual" aria-label="Демонстрация рабочего пространства NEXUS">
            <div className="visual-glow" />
            <div className="orbit orbit-one" /><div className="orbit orbit-two" />
            <div className="visual-card visual-main">
              <div className="visual-top"><div className="mini-brand"><Brand /></div><span className="live-pill"><i /> В ПРОЦЕССЕ</span></div>
              <div className="visual-kicker">ТЕКУЩАЯ ЗАДАЧА</div>
              <h3>Запустить новый продукт</h3>
              <p>От идеи до проверяемого MVP</p>
              <div className="visual-progress"><span /><span /><span /><span /></div>
              <div className="visual-progress-label"><b>03 / 04</b><span>этапа пройдено</span></div>
              <div className="visual-divider" />
              <div className="visual-agent-row"><span className="agent-icon violet"><Search size={15} /></span><div><b>Исследование рынка</b><small>Собраны альтернативы и ниши</small></div><CheckCircle /></div>
              <div className="visual-agent-row"><span className="agent-icon green"><Layers3 size={15} /></span><div><b>Проектирование</b><small>Сформирована структура продукта</small></div><CheckCircle /></div>
              <div className="visual-agent-row"><span className="agent-icon blue"><Cpu size={15} /></span><div><b>Сборка прототипа</b><small>В работе · интерфейс и логика</small></div><span className="spinner" /></div>
            </div>
            <div className="floating-note note-top"><span className="note-icon"><ShieldCheck size={16} /></span><div><b>Контроль результата</b><small>Критерии заданы заранее</small></div></div>
            <div className="floating-note note-bottom"><span className="note-icon note-icon-purple"><Zap size={16} /></span><div><b>Не просто ответ</b><small>Готовый рабочий артефакт</small></div></div>
            <div className="visual-caption">РАБОЧИЙ ПРОЦЕСС NEXUS <span>01 — 04</span></div>
          </div>
        </section>

        <section className="signal-strip">
          <div><span className="signal-number">01</span><b>Опиши цель</b><small>Обычным языком, без сложных настроек</small></div>
          <div><span className="signal-number">02</span><b>Согласуй план</b><small>Этапы, сроки и критерии приёмки</small></div>
          <div><span className="signal-number">03</span><b>Получи результат</b><small>Файлы, действия и понятный отчёт</small></div>
        </section>

        <section className="section how-section" id="how">
          <div className="section-heading">
            <div><div className="eyebrow">НЕ ЕЩЁ ОДИН ЧАТ</div><h2>Работа должна<br />заканчиваться результатом.</h2></div>
            <p>Вместо бесконечной переписки — управляемый процесс, в котором видно, что уже сделано, что происходит сейчас и что требуется от вас.</p>
          </div>
          <div className="how-grid">
            <article className="how-card how-card-featured"><span className="card-index">01 / ПОНЯТЬ</span><div className="how-icon"><Target size={21} /></div><h3>Сначала — правильная задача</h3><p>NEXUS помогает превратить идею в чёткое задание: цель, ограничения, ожидаемый формат и критерии готовности.</p><div className="brief-sample"><span>ЦЕЛЬ</span><b>Подготовить запуск интернет-магазина</b><div><i /> Бюджет до 80 000 ₽</div><div><i /> Срок — 3 недели</div><div><i /> Без платных интеграций на старте</div></div></article>
            <article className="how-card"><span className="card-index">02 / СПЛАНИРОВАТЬ</span><div className="how-icon icon-blue"><Workflow size={21} /></div><h3>План вместо хаоса</h3><p>Большая задача раскладывается на этапы. У каждого — свой исполнитель, статус и проверяемый результат.</p><div className="mini-timeline"><div className="timeline-line" /><span className="timeline-done"><Check size={12} /></span><span className="timeline-active"><i /></span><span className="timeline-next" /><div><b>Исследование</b><small>Завершено</small></div><div><b>Прототип</b><small>В работе</small></div><div><b>Проверка</b><small>Следующий этап</small></div></div></article>
            <article className="how-card"><span className="card-index">03 / ПРОВЕРИТЬ</span><div className="how-icon icon-green"><CheckCheck size={21} /></div><h3>Доказательство готовности</h3><p>Не просто «готово». Система показывает, какие критерии выполнены, какие требуют внимания и где лежит итоговый файл.</p><div className="checklist-sample"><div><span><Check size={13} /></span>Структура соответствует ТЗ</div><div><span><Check size={13} /></span>Файл открывается</div><div><span className="check-pending"><Clock3 size={13} /></span>Проверка на мобильном</div></div></article>
          </div>
        </section>

        <section className="section modules-section" id="modules">
          <div className="section-heading">
            <div><div className="eyebrow">ЕДИНАЯ СИСТЕМА · РАЗНЫЕ СПЕЦИАЛИСТЫ</div><h2>Одна точка входа<br />для разных задач.</h2></div>
            <p>Не нужно искать отдельный сервис под каждый тип работы. NEXUS будет объединять специализированные модули в одном рабочем пространстве.</p>
          </div>
          <div className="module-grid">
            {modules.map((module, index) => {
              const Icon = module.icon;
              return <article className="module-card" key={module.name}><div className={`module-icon ${module.tint}`}><Icon size={20} /></div><span className="module-index">0{index + 1}</span><h3>{module.name}</h3><p>{module.detail}</p><span className="module-state"><i />{module.state}</span></article>;
            })}
          </div>
          <div className="module-footnote"><Sparkles size={16} /> Архитектура модульная: новые инструменты можно добавлять без перестройки всего продукта.</div>
        </section>

        <section className="principles-section" id="principles">
          <div className="principles-copy"><div className="eyebrow eyebrow-light">ФУНДАМЕНТ NEXUS</div><h2>ИИ работает.<br /><span>Человек управляет.</span></h2><p>Система не должна скрывать свои действия. Пользователь видит план, стоимость, ход выполнения и подтверждает всё, что может повлиять на его деньги, данные или внешние сервисы.</p><button className="button button-white" onClick={onOpen}>Открыть NEXUS <ArrowUpRight size={16} /></button></div>
          <div className="principle-list"><div><span>01</span><div><b>Прозрачность</b><small>Понятно, что делает система и почему.</small></div><ShieldCheck size={19} /></div><div><span>02</span><div><b>Контроль расходов</b><small>Лимиты и подтверждение платных действий.</small></div><Gauge size={19} /></div><div><span>03</span><div><b>Свои данные и файлы</b><small>Результаты не теряются в истории чата.</small></div><Layers3 size={19} /></div><div><span>04</span><div><b>Проверяемость</b><small>Критерии и статусы без выдуманной готовности.</small></div><CheckCheck size={19} /></div></div>
        </section>

        <section className="closing-cta"><div className="eyebrow">NEXUS · РАБОЧЕЕ ПРОСТРАНСТВО НОВОГО ТИПА</div><h2>Хватит собирать работу<br />по разным вкладкам.</h2><p>Поставьте задачу. Остальное должно быть организовано.</p><button className="button button-primary button-large" onClick={onOpen}>Перейти в демо NEXUS <ArrowRight size={17} /></button></section>
      </main>

      <footer className="site-footer"><Brand /><span>© 2026 NEXUS. Сделано для тех, кто хочет доводить дела до конца.</span><div><a href="#principles">Принципы</a><a href="https://github.com/lsiwo/nexus" target="_blank" rel="noreferrer">GitHub <ArrowUpRight size={12} /></a></div></footer>
    </div>
  );
}

function CheckCircle() {
  return <span className="check-circle"><Check size={12} /></span>;
}

function Workspace({ onBack, onLogout }: { onBack: () => void; onLogout: () => void }) {
  const [page, setPage] = useState<Page>("overview");
  const [prompt, setPrompt] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<ApiProject[]>([]);
  const [events, setEvents] = useState<ApiEvent[]>([]);
  const [apiState, setApiState] = useState<"checking" | "online" | "offline">("checking");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [editingBriefId, setEditingBriefId] = useState<string | null>(null);
  const [briefDraft, setBriefDraft] = useState({ goal: "", context: "", constraints: "", acceptanceCriteria: "" });
  const [isSavingBrief, setIsSavingBrief] = useState(false);
  const [filter, setFilter] = useState<"Все" | TaskStatus>("Все");
  const [showMobileNav, setShowMobileNav] = useState(false);
  const [notice, setNotice] = useState("");
  const [agentStatus, setAgentStatus] = useState<ApiAgentStatus | null>(null);
  const [planningTaskId, setPlanningTaskId] = useState<string | null>(null);

  const visibleTasks = useMemo(() => filter === "Все" ? tasks : tasks.filter((task) => task.status === filter), [filter, tasks]);
  const completed = tasks.filter((task) => task.status === "Готово").length;

  useEffect(() => {
    let active = true;
    Promise.all([getApiHealth(), listTasks(), listProjects(), listEvents(), getAgentStatus()])
      .then(([, apiTasks, apiProjects, apiEvents, apiAgents]) => {
        if (!active) return;
        setTasks(apiTasks.map(mapApiTask));
        setProjects(apiProjects);
        setEvents(apiEvents);
        setAgentStatus(apiAgents);
        setApiState("online");
      })
      .catch(() => {
        if (!active) return;
        setApiState("offline");
        setNotice("NEXUS API недоступен. Новые задачи будут храниться только в этом браузере.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    try {
      await logoutApi();
    } catch {
      // Local logout still closes the workspace if the API is unreachable.
    } finally {
      onLogout();
    }
  }

  async function refreshEvents() {
    try {
      setEvents(await listEvents());
    } catch {
      // Keep the last successfully loaded event history.
    }
  }

  async function runPlanner(task: Task) {
    if (apiState !== "online" || task.id.startsWith("local-") || planningTaskId) return;
    setPlanningTaskId(task.id);
    setNotice("");
    try {
      const updated = await generateAgentPlan(task.id);
      setTasks((current) => current.map((item) => item.id === task.id ? mapApiTask(updated) : item));
      setNotice("Task Architect сформировал план и сохранил его в задаче.");
      await refreshEvents();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось запустить ИИ-планировщик.");
    } finally {
      setPlanningTaskId(null);
    }
  }

  function beginBriefEdit(task: Task) {
    if (apiState !== "online" || !task.brief || task.id.startsWith("local-")) {
      setNotice("Редактирование брифа доступно после подключения серверного API.");
      return;
    }
    setBriefDraft({
      goal: task.brief.goal,
      context: task.brief.context,
      constraints: task.brief.constraints.join("\n"),
      acceptanceCriteria: task.brief.acceptanceCriteria.join("\n"),
    });
    setEditingBriefId(task.id);
  }

  async function saveBrief(event: FormEvent<HTMLFormElement>, task: Task) {
    event.preventDefault();
    if (isSavingBrief || !task.brief) return;
    const splitLines = (value: string) => value.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean);
    setIsSavingBrief(true);
    try {
      const expectedVersion = task.briefVersions?.[task.briefVersions.length - 1]?.version || 1;
      const updated = await updateTaskBrief(task.id, {
        expectedVersion,
        goal: briefDraft.goal,
        context: briefDraft.context,
        constraints: splitLines(briefDraft.constraints),
        acceptanceCriteria: splitLines(briefDraft.acceptanceCriteria),
      });
      setTasks((current) => current.map((item) => item.id === task.id ? mapApiTask(updated) : item));
      setEditingBriefId(null);
      setNotice("Бриф сохранён. Создана версия " + updated.briefVersions?.[updated.briefVersions.length - 1]?.version + ".");
      await refreshEvents();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось сохранить новую версию брифа.");
    } finally {
      setIsSavingBrief(false);
    }
  }

  async function advanceTaskStatus(taskId: string) {
    const currentTask = tasks.find((task) => task.id === taskId);
    if (!currentTask) return;

    const nextStatus: Record<TaskStatus, TaskStatus> = {
      "В очереди": "В работе",
      "В работе": "Готово",
      "Готово": "В очереди",
    };
    const nextLabel = nextStatus[currentTask.status];
    const apiStatuses: Record<TaskStatus, ApiTaskStatus> = {
      "В очереди": "queued",
      "В работе": "in_progress",
      "Готово": "completed",
    };

    if (apiState === "online" && !taskId.startsWith("demo-")) {
      try {
        const updated = await updateTaskStatus(taskId, apiStatuses[nextLabel]);
        setTasks((current) => current.map((task) => task.id === taskId ? mapApiTask(updated) : task));
        await refreshEvents();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "Не удалось обновить статус задачи.");
      }
      return;
    }

    setTasks((current) => current.map((task) => task.id === taskId ? { ...task, status: nextLabel } : task));
  }

  async function submitTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = prompt.trim();
    if (!value || isSubmitting || apiState === "checking") return;

    setIsSubmitting(true);
    try {
      if (apiState === "online") {
        const created = await createTaskApi(value);
        setTasks((current) => [mapApiTask(created), ...current]);
        await refreshEvents();
        setNotice("Задача сохранена на сервере. Task Engine подготовил стартовый план; ИИ-исполнение пока не подключено.");
      } else {
        setTasks((current) => [{
          id: "local-" + Date.now(),
          title: value,
          detail: "Локальная задача · backend недоступен",
          status: "В очереди",
          category: "Новая задача",
          time: new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }),
        }, ...current]);
        setNotice("Backend недоступен: задача сохранена только в этом браузере.");
      }
      setPrompt("");
      setPage("overview");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось сохранить задачу.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const navItems = [
    { id: "overview" as const, label: "Обзор", icon: LayoutDashboard },
    { id: "projects" as const, label: "Проекты", icon: FolderKanban, count: String(projects.length || 2) },
    { id: "agents" as const, label: "ИИ-агенты", icon: WandSparkles, count: "1" },
    { id: "modules" as const, label: "Модули", icon: Blocks },
    { id: "history" as const, label: "История", icon: Clock3 },
  ];

  return (
    <div className="workspace-shell">
      <aside className={`workspace-sidebar ${showMobileNav ? "sidebar-open" : ""}`}>
        <div className="workspace-brand-row"><button className="brand-link" onClick={onBack} aria-label="На главную"><Brand /></button><button className="icon-button sidebar-close" onClick={() => setShowMobileNav(false)} aria-label="Закрыть меню"><X size={17} /></button></div>
        <button className="workspace-switcher"><span className="workspace-avatar">N</span><span><b>Моё пространство</b><small>Личный тариф</small></span><ChevronDown size={15} /></button>
        <div className="sidebar-label">РАБОЧАЯ СРЕДА</div>
        <nav className="workspace-nav" aria-label="Разделы рабочего пространства">
          {navItems.map((item) => {
            const Icon = item.icon;
            return <button key={item.id} className={page === item.id ? "active" : ""} onClick={() => { setPage(item.id); setShowMobileNav(false); }}><Icon size={17} /><span>{item.label}</span>{item.count && <small>{item.count}</small>}</button>;
          })}
        </nav>
        <div className="sidebar-label sidebar-label-projects">БЫСТРЫЙ ДОСТУП</div>
        <button className="project-shortcut" onClick={() => setPage("projects")}><span className="project-dot purple-dot" />Запуск NEXUS</button>
        <button className="project-shortcut" onClick={() => setPage("projects")}><span className="project-dot blue-dot" />Личные задачи</button>
        <div className="sidebar-bottom">
          <div className="usage-card"><div className="usage-title"><span>Хранилище</span><span>{apiState === "online" ? "Сервер" : "Локально"}</span></div><div className="usage-meter"><i /></div><small>{apiState === "online" ? "Локальный backend подключён" : "Серверное API недоступно"}</small></div>
          <button className="sidebar-settings" onClick={() => setNotice("Настройки появятся в следующем этапе разработки.")}><Settings2 size={17} />Настройки</button>
          <div className="profile-row"><span className="profile-avatar">В</span><div><b>Владелец NEXUS</b><small>Защищённая сессия</small></div><MoreHorizontal size={18} /></div>
        </div>
      </aside>

      {showMobileNav && <button className="mobile-scrim" onClick={() => setShowMobileNav(false)} aria-label="Закрыть меню" />}

      <main className="workspace-main">
        <header className="workspace-topbar">
          <div className="topbar-left"><button className="icon-button mobile-menu" onClick={() => setShowMobileNav(true)} aria-label="Открыть меню"><Menu size={19} /></button><span className="breadcrumb">Моё пространство</span><ChevronRight size={14} /><span className="breadcrumb-current">{pageCopy[page].title}</span></div>
          <div className="topbar-right"><span className={`demo-indicator ${apiState === "online" ? "api-online" : apiState === "offline" ? "api-offline" : ""}`}><i /> {apiState === "online" ? "CORE ONLINE" : apiState === "offline" ? "LOCAL MODE" : "ПОДКЛЮЧЕНИЕ"}</span><button className="icon-button" aria-label="Поиск" onClick={() => setNotice("Поиск по рабочему пространству появится позже.")}><Search size={17} /></button><button className="icon-button" aria-label="Справка" onClick={() => setNotice("Это демонстрационный интерфейс NEXUS. Реальные AI-интеграции будут подключены отдельно.")}><CircleHelp size={17} /></button><span className="topbar-divider" /><button className="icon-button" aria-label="Выйти из аккаунта" title="Выйти из аккаунта" onClick={() => void handleLogout()}><LogOut size={17} /></button><span className="topbar-avatar">В</span></div>
        </header>

        <div className="workspace-content">
          <div className="workspace-heading"><div><div className="eyebrow">ПОНЕДЕЛЬНИК, 14 ДЕКАБРЯ</div><h1>{pageCopy[page].title}</h1><p>{pageCopy[page].subtitle}</p></div><button className="button button-dark workspace-new" onClick={() => document.getElementById("task-prompt")?.focus()}><Plus size={16} /> Новая задача</button></div>

          {notice && <div className="notice-bar"><span><CheckCircle />{notice}</span><button onClick={() => setNotice("")} aria-label="Закрыть"><X size={15} /></button></div>}

          {page === "overview" && <>
            <div className="stats-grid">
              <div className="stat-card"><div className="stat-top"><span>Активные задачи</span><span className="stat-icon stat-purple"><Activity size={16} /></span></div><strong>{tasks.filter((task) => task.status !== "Готово").length.toString().padStart(2, "0")}</strong><small><span className="stat-positive">+1</span> за сегодня</small></div>
              <div className="stat-card"><div className="stat-top"><span>Завершено</span><span className="stat-icon stat-green"><CheckCheck size={16} /></span></div><strong>{completed.toString().padStart(2, "0")}</strong><small>Задач в рабочем пространстве</small></div>
              <div className="stat-card"><div className="stat-top"><span>Проекты</span><span className="stat-icon stat-blue"><FolderKanban size={16} /></span></div><strong>{String(projects.length).padStart(2, "0")}</strong><small>В рабочем пространстве</small></div>
              <div className="stat-card"><div className="stat-top"><span>Контроль</span><span className="stat-icon stat-orange"><ShieldCheck size={16} /></span></div><strong>100%</strong><small>Все действия под контролем</small></div>
            </div>

            <section className="task-composer">
              <div className="composer-heading"><div className="composer-spark"><WandSparkles size={18} /></div><div><h2>Что нужно сделать?</h2><p>Опишите результат — NEXUS поможет превратить его в рабочий план.</p></div><span className="composer-beta">NEXUS CORE</span></div>
              <form onSubmit={submitTask}>
                <textarea id="task-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Например: проанализируй рынок, найди 5 перспективных ниш для небольшого бизнеса и подготовь план запуска с бюджетом до 50 000 ₽…" rows={3} />
                <div className="composer-footer"><div className="composer-tools"><button type="button" onClick={() => setNotice("Прикрепление файлов будет добавлено вместе с файловым модулем.")}><Paperclip size={15} />Файл</button><button type="button" onClick={() => setNotice("Шаблоны задач появятся в следующем обновлении.")}><Command size={15} />Шаблоны</button><span className="composer-hint">Enter — новая строка</span></div><button className="button button-primary composer-submit" type="submit" disabled={!prompt.trim() || isSubmitting || apiState === "checking"}>{isSubmitting ? "Сохраняем…" : "Добавить задачу"} <ArrowRight size={15} /></button></div>
              </form>
            </section>

            <section className="task-section">
              <div className="section-toolbar"><div><h2>Рабочий поток</h2><p>Задачи и их текущее состояние</p></div><div className="task-filters"><Filter size={15} />{(["Все", "В работе", "В очереди", "Готово"] as const).map((item) => <button key={item} className={filter === item ? "selected" : ""} onClick={() => setFilter(item)}>{item}</button>)}</div></div>
              <div className="task-list">
                {visibleTasks.length === 0 ? <div className="empty-state"><Layers3 size={22} /><b>Здесь пока пусто</b><span>Выберите другой фильтр или добавьте задачу.</span></div> : visibleTasks.map((task) => (
                  <div className="task-entry" key={task.id}>
                    <article className="task-row">
                      <span className={`task-status-icon ${task.status === "Готово" ? "is-done" : task.status === "В работе" ? "is-active" : "is-queued"}`}>
                        {task.status === "Готово" ? <Check size={14} /> : task.status === "В работе" ? <Activity size={14} /> : <Clock3 size={14} />}
                      </span>
                      <div className="task-main"><b>{task.title}</b><small>{task.detail}</small></div>
                      <span className="task-category">{task.category}</span>
                      <button className={`task-status-label ${task.status === "Готово" ? "label-done" : task.status === "В работе" ? "label-active" : "label-queued"}`} onClick={() => advanceTaskStatus(task.id)} title="Нажмите, чтобы изменить статус">{task.status}</button>
                      <time>{task.time}</time>
                      <button className="icon-button task-more" aria-label={`План задачи: ${task.title}`} title="Показать план" onClick={() => setExpandedTaskId((current) => current === task.id ? null : task.id)}><ChevronDown size={17} /></button>
                    </article>
                    {expandedTaskId === task.id && (
                      <div className="task-plan-panel">
                        {task.brief && <section className="task-brief-section">
                          <div className="task-brief-heading">
                            <div><b>Бриф · версия {task.briefVersions?.[task.briefVersions.length - 1]?.version || 1}</b><small>Цель, контекст и критерии приёмки</small></div>
                            {apiState === "online" && !task.id.startsWith("local-") && <button type="button" className="brief-edit-button" onClick={() => beginBriefEdit(task)}>Редактировать</button>}
                          </div>
                          <div className="task-brief-content">
                            <b>Цель</b><p>{task.brief.goal}</p>
                            <b>Контекст</b><p>{task.brief.context || "Не указан"}</p>
                            <b>Ограничения</b>
                            {task.brief.constraints.length ? <ul>{task.brief.constraints.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>Не указаны</p>}
                            <b>Критерии приёмки</b>
                            <ul>{task.brief.acceptanceCriteria.map((item, index) => <li key={index}>{item}</li>)}</ul>
                          </div>
                          {task.briefVersions && task.briefVersions.length > 1 && <div className="brief-version-history">
                            <small>История версий</small>
                            {task.briefVersions.map((version) => <span key={version.version}>v{version.version} · {new Date(version.createdAt).toLocaleDateString("ru-RU")}</span>)}
                          </div>}
                        </section>}
                        {editingBriefId === task.id && <form className="brief-editor" onSubmit={(event) => void saveBrief(event, task)}>
                          <label>Цель</label>
                          <input value={briefDraft.goal} onChange={(event) => setBriefDraft((current) => ({ ...current, goal: event.target.value }))} maxLength={180} required />
                          <label>Контекст</label>
                          <textarea rows={3} value={briefDraft.context} onChange={(event) => setBriefDraft((current) => ({ ...current, context: event.target.value }))} maxLength={5000} />
                          <label>Ограничения · каждый пункт с новой строки</label>
                          <textarea rows={2} value={briefDraft.constraints} onChange={(event) => setBriefDraft((current) => ({ ...current, constraints: event.target.value }))} />
                          <label>Критерии приёмки · каждый пункт с новой строки</label>
                          <textarea rows={3} value={briefDraft.acceptanceCriteria} onChange={(event) => setBriefDraft((current) => ({ ...current, acceptanceCriteria: event.target.value }))} required />
                          <div className="brief-editor-actions">
                            <button type="button" className="brief-cancel-button" onClick={() => setEditingBriefId(null)} disabled={isSavingBrief}>Отмена</button>
                            <button type="submit" className="brief-save-button" disabled={isSavingBrief}>{isSavingBrief ? "Сохраняем…" : "Сохранить версию"}</button>
                          </div>
                        </form>}
                        {apiState === "online" && !task.id.startsWith("local-") && <div className="agent-plan-actions">
                          <div><b>Task Architect</b><small>Анализ брифа и создание подробного плана с помощью ИИ.</small></div>
                          <button type="button" className="button button-primary" onClick={() => void runPlanner(task)} disabled={planningTaskId !== null || !agentStatus?.planner.ready}>
                            <WandSparkles size={14} />{planningTaskId === task.id ? "Агент анализирует…" : task.agentPlan ? "Обновить ИИ-план" : "Сформировать ИИ-план"}
                          </button>
                        </div>}
                        {task.agentPlan && <section className="agent-plan-result">
                          <div className="agent-plan-result-top"><b>Вывод Task Architect</b><span>{task.agentPlan.model} · {new Date(task.agentPlan.generatedAt).toLocaleString("ru-RU")}</span></div>
                          <p>{task.agentPlan.summary}</p>
                          {task.agentPlan.risks.length > 0 && <div className="agent-plan-notes"><b>Риски</b><ul>{task.agentPlan.risks.map((risk, index) => <li key={index}>{risk}</li>)}</ul></div>}
                          {task.agentPlan.questions.length > 0 && <div className="agent-plan-notes"><b>Нужно уточнить</b><ul>{task.agentPlan.questions.map((question, index) => <li key={index}>{question}</li>)}</ul></div>}
                        </section>}
                        <div className="task-plan-heading"><b>{task.agentPlan ? "План ИИ-агента" : "Стартовый план"}</b><small>{task.agentPlan ? "Сформирован моделью и сохранён в задаче" : "Базовая структура Task Engine · ожидает ИИ-планирования"}</small></div>
                        {task.plan ? task.plan.map((step) => (
                          <div className="task-plan-step" key={step.id}>
                            <span>{step.order}</span>
                            <div><b>{step.title}</b><small>{step.description}</small>{step.deliverable && <small className="agent-step-deliverable">Результат: {step.deliverable}</small>}{step.acceptanceCriteria && <ul className="agent-step-criteria">{step.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>}</div>
                            <em>{step.status === "completed" ? "Готово" : step.status === "in_progress" ? "В работе" : "Ожидает"}</em>
                          </div>
                        )) : <p className="task-plan-empty">Для этой локальной задачи серверный план ещё не создан.</p>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="task-list-footer"><span>Показано {visibleTasks.length} из {tasks.length} задач</span><button onClick={() => setFilter("Все")}>Сбросить фильтр <ArrowRight size={13} /></button></div>
            </section>
          </>}

          {page === "projects" && <section className="content-panel">
            <div className="panel-title-row">
              <div><h2>Ваши проекты</h2><p>Проекты, загруженные из локального хранилища NEXUS.</p></div>
              <button className="button button-primary" onClick={() => setNotice("Создание проектов будет следующим шагом Task Engine.")}><Plus size={15} /> Создать проект</button>
            </div>
            {projects.length === 0 ? <div className="empty-state"><FolderKanban size={22} /><b>Проектов пока нет</b><span>Создайте первый проект, чтобы группировать задачи.</span></div> : <div className="project-grid">
              {projects.map((project) => {
                const projectTasks = tasks.filter((task) => task.projectId === project.id);
                const doneTasks = projectTasks.filter((task) => task.status === "Готово").length;
                const progress = projectTasks.length ? Math.round((doneTasks / projectTasks.length) * 100) : 0;
                return <article className="project-card" key={project.id}>
                  <div className="project-card-top">
                    <span className={`project-cover ${project.status === "active" ? "cover-violet" : "cover-blue"}`}><Layers3 size={22} /></span>
                    <span className={`project-state ${project.status === "active" ? "state-live" : "state-draft"}`}>{project.status === "active" ? "Активен" : "Черновик"}</span>
                  </div>
                  <h3>{project.name}</h3>
                  <p>{project.description}</p>
                  <div className="project-progress"><div><span>Завершено задач</span><b>{progress}%</b></div><i><span style={{ width: progress + "%" }} /></i></div>
                  <div className="project-card-foot"><span>{projectTasks.length} задач</span><span>Обновлён {new Date(project.updatedAt).toLocaleDateString("ru-RU")}</span></div>
                </article>;
              })}
            </div>}
          </section>}

          {page === "agents" && <section className="content-panel">
            <div className="panel-title-row"><div><h2>Команда NEXUS</h2><p>Каждый агент имеет узкую специализацию и ограниченные полномочия.</p></div><span className="planned-label">AGENT RUNTIME 0.1</span></div>
            <div className="agent-catalog-grid">
              <article className="agent-card agent-card-featured">
                <div className="agent-card-top"><span className="agent-card-icon"><WandSparkles size={19} /></span><span className={agentStatus?.planner.ready ? "agent-state agent-state-ready" : "agent-state"}>{agentStatus?.planner.ready ? "Провайдер настроен" : "Требует настройки"}</span></div>
                <h3>Task Architect</h3><p>Анализирует бриф, разбивает работу на этапы, формирует результаты, критерии приёмки и список рисков.</p>
                <div className="agent-card-meta"><span>Провайдер</span><b>{agentStatus?.planner.model || "Модель не выбрана"}</b></div>
                <div className="agent-card-meta"><span>Режим</span><b>{agentStatus?.planner.mode === "local" ? "Локальная модель" : agentStatus?.planner.mode === "cloud" ? "Облачная модель" : "Не настроен"}</b></div>
                {!agentStatus?.planner.ready && <p className="agent-config-hint">{agentStatus?.planner.reason || "Проверяем настройки модели…"}</p>}
                <ul><li>Структурированное планирование</li><li>Проверяемые результаты каждого этапа</li><li>Сохранение плана в задаче</li></ul>
              </article>
              <article className="agent-card"><div className="agent-card-top"><span className="agent-card-icon agent-card-blue"><Compass size={19} /></span><span className="agent-state">Следующий этап</span></div><h3>Research Agent</h3><p>Исследование рынка, проверка источников и подготовка сравнительных отчётов.</p></article>
              <article className="agent-card"><div className="agent-card-top"><span className="agent-card-icon agent-card-green"><Workflow size={19} /></span><span className="agent-state">Следующий этап</span></div><h3>Sales & Support Agents</h3><p>Обработка обращений, подготовка ответов и помощь в работе с клиентскими заявками.</p></article>
              <article className="agent-card"><div className="agent-card-top"><span className="agent-card-icon agent-card-orange"><Blocks size={19} /></span><span className="agent-state">Следующий этап</span></div><h3>Developer Agent</h3><p>Анализ кода, подготовка изменений и тестов в изолированном рабочем окружении.</p></article>
            </div>
            <div className="info-callout"><LockKeyhole size={17} /><span><b>Граница безопасности.</b> Сейчас Task Architect только формирует текстовый план. Выполнение команд, доступ к файлам, отправка сообщений и финансовые операции отключены.</span></div>
          </section>}

          {page === "modules" && <section className="content-panel"><div className="panel-title-row"><div><h2>Инструменты NEXUS</h2><p>Модули будут подключаться к единому движку задач.</p></div><span className="planned-label">АРХИТЕКТУРА MVP</span></div><div className="workspace-module-grid">{modules.map((module) => { const Icon = module.icon; return <article className="workspace-module-card" key={module.name}><div className={`module-icon ${module.tint}`}><Icon size={20} /></div><h3>{module.name}</h3><p>{module.detail}</p><span className="module-state"><i />{module.state}</span></article>; })}</div><div className="info-callout"><LockKeyhole size={17} /><span><b>Безопасное подключение.</b> Каждый модуль получит только те права, которые вы ему разрешите. Внешние действия будут требовать подтверждения.</span></div></section>}

          {page === "history" && <section className="content-panel">
            <div className="panel-title-row">
              <div><h2>Последние события</h2><p>История задач и отдельный журнал событий безопасности.</p></div>
              <a className="button button-primary" href="/api/audit/export" download="nexus-audit.json"><Download size={15} />Экспорт аудита</a>
            </div>
            {events.length === 0 ? <div className="empty-state"><Clock3 size={22} /><b>Событий пока нет</b><span>Создание и изменение задач появятся здесь.</span></div> : <div className="history-list">
              {events.map((event) => {
                const isCompleted = event.type === "task.completed" || event.to === "completed";
                const isProgress = event.type === "task.started" || event.to === "in_progress";
                return <div key={event.id}>
                  <span className={`history-icon ${isCompleted ? "done" : isProgress ? "progress" : "created"}`}>{isCompleted ? <Check size={15} /> : isProgress ? <Activity size={15} /> : <Plus size={15} />}</span>
                  <div><b>{event.title || "Событие NEXUS"}</b><small>{describeEvent(event)}</small></div>
                  <time>{new Date(event.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>
                </div>;
              })}
            </div>}
          </section>}

          <footer className="workspace-footer"><span>© 2026 NEXUS · CORE 0.5.0</span><span><i /> {apiState === "online" ? "Локальный backend подключён" : apiState === "offline" ? "Работа в локальном режиме" : "Проверяем подключение API"}</span><a href="https://github.com/lsiwo/nexus" target="_blank" rel="noreferrer"><Github size={14} /> Исходный код</a></footer>
        </div>
      </main>
    </div>
  );
}

type AuthMode = "checking" | "setup" | "login" | "offline" | "authenticated";

function AuthGate({ onBack }: { onBack: () => void }) {
  const [mode, setMode] = useState<AuthMode>("checking");
  const [username, setUsername] = useState("owner");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const handleUnauthorized = () => {
      setMode("login");
      setPassword("");
      setError("Сессия завершилась или была отозвана. Войдите снова.");
    };
    window.addEventListener("nexus:unauthorized", handleUnauthorized);
    getAuthStatus()
      .then((status) => {
        if (!active) return;
        setMode(status.authenticated ? "authenticated" : status.setupRequired ? "setup" : "login");
      })
      .catch(() => {
        if (active) setMode("offline");
      });
    return () => {
      active = false;
      window.removeEventListener("nexus:unauthorized", handleUnauthorized);
    };
  }, []);

  async function refreshStatus() {
    setMode("checking");
    setError("");
    try {
      const status = await getAuthStatus();
      setMode(status.authenticated ? "authenticated" : status.setupRequired ? "setup" : "login");
    } catch {
      setMode("offline");
    }
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (mode === "setup" && password !== confirmation) {
      setError("Пароли не совпадают.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "setup") await setupOwnerApi(username, password, setupToken);
      else await loginApi(username, password);
      setPassword("");
      setConfirmation("");
      setSetupToken("");
      setMode("authenticated");
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Не удалось выполнить вход.");
    } finally {
      setBusy(false);
    }
  }

  if (mode === "authenticated") {
    return <Workspace onBack={onBack} onLogout={() => { setMode("login"); setError("Вы вышли из аккаунта."); }} />;
  }

  return (
    <main className="auth-screen">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand"><Brand /></div>
        <div className="auth-eyebrow"><LockKeyhole size={13} /> ЗАЩИЩЁННОЕ РАБОЧЕЕ ПРОСТРАНСТВО</div>
        {mode === "checking" ? (
          <div className="auth-state"><span className="auth-spinner" /><h1 id="auth-title">Проверяем доступ…</h1><p>Подключаем защищённую сессию NEXUS.</p></div>
        ) : mode === "offline" ? (
          <div className="auth-state"><h1 id="auth-title">Backend недоступен</h1><p>Не удалось проверить учётную запись. Демо-режим без серверной авторизации отключён, чтобы не сохранять рабочие данные без защиты.</p><button className="button button-primary auth-submit" onClick={() => void refreshStatus()}>Повторить подключение</button></div>
        ) : (
          <>
            <h1 id="auth-title">{mode === "setup" ? "Создайте аккаунт владельца" : "С возвращением"}</h1>
            <p className="auth-description">{mode === "setup" ? "Первый запуск: создайте единственную локальную учётную запись. Сначала возьмите одноразовый код из терминала, где запущен API." : "Введите данные владельца, чтобы открыть своё рабочее пространство."}</p>
            <form className="auth-form" onSubmit={submitAuth}>
              {mode === "setup" && <>
                <label htmlFor="nexus-setup-token">Одноразовый код из терминала API</label>
                <input id="nexus-setup-token" type="password" value={setupToken} onChange={(event) => setSetupToken(event.target.value.trim())} autoComplete="off" spellCheck={false} maxLength={64} required />
              </>}
              <label htmlFor="nexus-username">Имя пользователя</label>
              <input id="nexus-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" minLength={3} maxLength={32} required />
              <label htmlFor="nexus-password">Пароль</label>
              <input id="nexus-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "setup" ? "new-password" : "current-password"} minLength={mode === "setup" ? 14 : 1} maxLength={128} required />
              {mode === "setup" && <>
                <label htmlFor="nexus-password-confirm">Повторите пароль</label>
                <input id="nexus-password-confirm" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={14} maxLength={128} required />
                <small className="auth-hint">Используйте уникальную парольную фразу длиной не менее 14 символов.</small>
              </>}
              {error && <div className="auth-error" role="alert">{error}</div>}
              <button className="button button-primary auth-submit" type="submit" disabled={busy || !username.trim() || !password || (mode === "setup" && !setupToken.trim())}>{busy ? "Проверяем…" : mode === "setup" ? "Создать защищённый аккаунт" : "Войти в NEXUS"} <ArrowRight size={16} /></button>
            </form>
          </>
        )}
        <button className="auth-back" onClick={onBack}>Вернуться на главную</button>
        <div className="auth-footnote"><ShieldCheck size={14} /> Cookie HttpOnly · SameSite Strict · сессия с тайм-аутом</div>
      </section>
    </main>
  );
}

export default function App() {
  const [view, setView] = useState<View>("home");
  return view === "home" ? <Home onOpen={() => setView("workspace")} /> : <AuthGate onBack={() => setView("home")} />;
}
