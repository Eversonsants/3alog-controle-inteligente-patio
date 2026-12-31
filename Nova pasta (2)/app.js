/* =====================================================
   3ALOG - CONTROLE INTELIGENTE DE PÁTIO
   SISTEMA OPERACIONAL - VERSÃO MULTIPERFIS
===================================================== */

/* =====================================================
   CONFIGURAÇÃO SUPABASE
===================================================== */

const cfg = window.APP_CONFIG || {};

const configured =
  typeof cfg.SUPABASE_URL === "string" &&
  cfg.SUPABASE_URL.startsWith("https://") &&
  !cfg.SUPABASE_URL.includes("/rest/v1") &&
  typeof cfg.SUPABASE_ANON_KEY === "string" &&
  cfg.SUPABASE_ANON_KEY.length > 20 &&
  !cfg.SUPABASE_ANON_KEY.includes("COLE_");

const supabaseClient =
  configured && window.supabase
    ? window.supabase.createClient(
        cfg.SUPABASE_URL,
        cfg.SUPABASE_ANON_KEY
      )
    : null;

/* =====================================================
   CONFIGURAÇÕES OPERACIONAIS
===================================================== */

const CAPACIDADE_PADRAO = 32;
const CAPACIDADE_MAXIMA = 40;

const ROLE_LABELS = {
  admin: "Administrador",
  diretoria: "Diretoria",
  gestao: "Gestão",
  conferente: "Conferente",
  operador: "Operador",
  atendimento: "Atendimento",
  transporte: "Transporte"
};

const MANAGEMENT_ROLES = [
  "admin",
  "diretoria",
  "gestao"
];

const OPERATIONAL_ROLES = [
  "admin",
  "diretoria",
  "gestao",
  "conferente"
];

/* =====================================================
   VARIÁVEIS
===================================================== */

let currentUser = null;
let profile = null;
let blocks = [];
let yards = [];
let units = [];
let auditCache = [];

const $ = id => document.getElementById(id);

/* =====================================================
   FUNÇÕES GERAIS
===================================================== */

function msg(id, text) {
  const element = $(id);
  if (element) element.textContent = text;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function numberBR(value) {
  return Number(value || 0).toLocaleString("pt-BR");
}

function getRoleLabel(role) {
  return ROLE_LABELS[role] || "Não identificado";
}

function canManageUsers() {
  return MANAGEMENT_ROLES.includes(profile?.role) &&
    profile?.active === true;
}

function canOperateYard() {
  return OPERATIONAL_ROLES.includes(profile?.role) &&
    profile?.active === true;
}

function requireOperation() {
  if (!canOperateYard()) {
    alert("Seu perfil possui permissão somente para consulta.");
    return false;
  }

  return true;
}

function requireManagement() {
  if (!canManageUsers()) {
    alert("Seu perfil não possui permissão para gerenciar usuários.");
    return false;
  }

  return true;
}

function getBlockName(blockId) {
  return (
    blocks.find(block => block.id === blockId)?.name ||
    "Bloco não identificado"
  );
}

function getYardName(slotId) {
  return (
    yards.find(yard => yard.id === slotId)?.name ||
    "Quadra não identificada"
  );
}

function getLocation(unit) {
  const blockName =
    unit.yard_blocks?.name || getBlockName(unit.block_id);

  const yardName =
    unit.yard_slots?.name || getYardName(unit.slot_id);

  return `${blockName} / ${yardName}`;
}

/* =====================================================
   BIBLIOTECAS EXTERNAS
===================================================== */

function loadExternalScript(src, check) {
  if (check()) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = [...document.scripts].find(
      script => script.src === src
    );

    if (existing) {
      if (check()) {
        resolve();
        return;
      }

      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", reject, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = src;

    script.onload = resolve;

    script.onerror = () => reject(
      new Error("Não foi possível carregar a biblioteca externa.")
    );

    document.head.appendChild(script);
  });
}

async function ensureExcelLibrary() {
  await loadExternalScript(
    "https://cdn.jsdelivr.net/npm/exceljs/dist/exceljs.min.js",
    () => !!window.ExcelJS
  );
}

async function ensurePdfTableLibrary() {
  if (window.jspdf?.jsPDF?.prototype?.autoTable) return;

  await loadExternalScript(
    "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js",
    () => !!window.jspdf?.jsPDF?.prototype?.autoTable
  );
}

function getLogoDataUrl() {
  return new Promise(resolve => {
    const img = new Image();

    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");

        canvas.width = img.naturalWidth || 500;
        canvas.height = img.naturalHeight || 200;

        const context = canvas.getContext("2d");
        context.drawImage(img, 0, 0);

        resolve(canvas.toDataURL("image/png"));
      } catch (error) {
        console.warn("Não foi possível converter a logo:", error);
        resolve(null);
      }
    };

    img.onerror = () => resolve(null);

    img.src = "logo-3alog.webp";
  });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename;

  document.body.appendChild(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getReportUnits() {
  return [...units].sort((a, b) => {
    const blockCompare = getBlockName(a.block_id).localeCompare(
      getBlockName(b.block_id),
      "pt-BR"
    );

    if (blockCompare !== 0) return blockCompare;

    const yardCompare = getYardName(a.slot_id).localeCompare(
      getYardName(b.slot_id),
      "pt-BR"
    );

    if (yardCompare !== 0) return yardCompare;

    return Number(a.stack_position || 0) -
      Number(b.stack_position || 0);
  });
}

/* =====================================================
   CONTROLE DE CAPACIDADE E EMPILHAMENTO
===================================================== */

function countInYard(slotId) {
  return units.filter(unit => unit.slot_id === slotId).length;
}

function findFreePosition(slotId, excludeId = null) {
  const usedPositions = new Set(
    units
      .filter(unit =>
        unit.slot_id === slotId &&
        unit.id !== excludeId
      )
      .map(unit => Number(unit.stack_position))
      .filter(position => position >= 1 && position <= 40)
  );

  for (let position = 1; position <= CAPACIDADE_MAXIMA; position++) {
    if (!usedPositions.has(position)) return position;
  }

  return null;
}

function getYardStatus(count) {
  if (count >= CAPACIDADE_MAXIMA) {
    return {
      label: "LOTADA",
      className: "status-critical"
    };
  }

  if (count >= CAPACIDADE_PADRAO) {
    return {
      label: "ALERTA",
      className: "status-warning"
    };
  }

  return {
    label: "NORMAL",
    className: "status-normal"
  };
}

/* =====================================================
   LOGIN E SESSÃO
===================================================== */

function showApp() {
  $("login")?.classList.add("hidden");
  $("app")?.classList.remove("hidden");

  if ($("userLabel")) {
    $("userLabel").textContent =
      profile?.full_name || currentUser?.email || "Usuário";
  }

  if ($("roleLabel")) {
    $("roleLabel").textContent = getRoleLabel(profile?.role);
  }

  document.querySelectorAll(".admin-only").forEach(element => {
    element.classList.toggle(
      "hidden",
      !canManageUsers()
    );
  });

  $("newContainer")?.classList.toggle(
    "hidden",
    !canOperateYard()
  );

  $("newContainer2")?.classList.toggle(
    "hidden",
    !canOperateYard()
  );

  $("createUserForm")?.classList.toggle(
    "hidden",
    !canManageUsers()
  );

  ensureUserRoleField();
  ensureUsersActionsHeader();
}

function showLogin() {
  $("app")?.classList.add("hidden");
  $("login")?.classList.remove("hidden");
}

async function login(event) {
  event.preventDefault();

  if (!supabaseClient) {
    msg(
      "loginMsg",
      "Verifique a URL e a chave pública do Supabase no config.js."
    );
    return;
  }

  const identifier =
    $("email")?.value.trim().toLowerCase() || "";

  const password = $("password")?.value || "";

  if (!identifier || !password) {
    msg("loginMsg", "Informe usuário e senha.");
    return;
  }

  let email = identifier;

  if (!identifier.includes("@")) {
    if (!/^3alog\.[a-z0-9._-]+$/.test(identifier)) {
      msg(
        "loginMsg",
        "Usuário inválido. Utilize o formato 3alog.nome."
      );
      return;
    }

    email = `${identifier}@users.3alog.internal`;
  }

  const button =
    $("loginForm")?.querySelector('[type="submit"]');

  if (button) button.disabled = true;

  msg("loginMsg", "Validando acesso...");

  try {
    const { data, error } =
      await supabaseClient.auth.signInWithPassword({
        email,
        password
      });

    if (error) throw error;

    currentUser = data.user;

    const { data: userProfile, error: profileError } =
      await supabaseClient
        .from("profiles")
        .select("*")
        .eq("id", currentUser.id)
        .single();

    if (profileError) throw profileError;

    if (!userProfile || userProfile.active !== true) {
      await supabaseClient.auth.signOut();

      currentUser = null;
      profile = null;

      throw new Error(
        "Seu acesso está inativo. Procure a administração."
      );
    }

    profile = userProfile;

    await loadData();

    msg("loginMsg", "");

  } catch (error) {
    console.error("Erro no login:", error);

    currentUser = null;
    profile = null;

    await supabaseClient.auth.signOut();

    msg(
      "loginMsg",
      error.message || "Não foi possível entrar."
    );

  } finally {
    if (button) button.disabled = false;
  }
}

async function logout() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }

  currentUser = null;
  profile = null;
  blocks = [];
  yards = [];
  units = [];
  auditCache = [];

  showLogin();
}

/* =====================================================
   CARREGAMENTO DOS DADOS
===================================================== */

async function loadData() {
  if (!supabaseClient || !currentUser) {
    showLogin();
    return;
  }

  try {
    const [
      blocksResult,
      yardsResult,
      unitsResult,
      profileResult
    ] = await Promise.all([

      supabaseClient
        .from("yard_blocks")
        .select("*")
        .order("name"),

      supabaseClient
        .from("yard_slots")
        .select("*, yard_blocks(name)")
        .order("block_id")
        .order("name"),

      supabaseClient
        .from("containers")
        .select("*, yard_blocks(name), yard_slots(name)")
        .eq("status", "in_yard")
        .order("created_at", { ascending: false }),

      supabaseClient
        .from("profiles")
        .select("*")
        .eq("id", currentUser.id)
        .single()
    ]);

    if (blocksResult.error) throw blocksResult.error;
    if (yardsResult.error) throw yardsResult.error;
    if (unitsResult.error) throw unitsResult.error;
    if (profileResult.error) throw profileResult.error;

    if (profileResult.data?.active !== true) {
      await logout();
      throw new Error("Seu acesso está inativo.");
    }

    blocks = blocksResult.data || [];
    yards = yardsResult.data || [];
    units = unitsResult.data || [];
    profile = profileResult.data;

    render();
    showApp();

  } catch (error) {
    console.error("Erro ao carregar dados:", error);

    alert(
      "Não foi possível carregar os dados do pátio:\n" +
      error.message
    );
  }
}

/* =====================================================
   RENDERIZAÇÃO GERAL
===================================================== */

function render() {
  if ($("total")) {
    $("total").textContent = numberBR(units.length);
  }

  if ($("blockCount")) {
    $("blockCount").textContent = numberBR(blocks.length);
  }

  if ($("yardCount")) {
    $("yardCount").textContent = numberBR(yards.length);
  }

  if ($("missing")) {
    $("missing").textContent = numberBR(
      units.filter(unit => !unit.instruction).length
    );
  }

  fillBlockSelects();
  fillQuadras();

  renderDashboard();
  renderTables();
  renderYard();
}

/* =====================================================
   SELETORES DE BLOCOS E QUADRAS
===================================================== */

function fillBlockSelects() {
  ["blockFilter", "filterBlock", "block"].forEach(id => {
    const element = $(id);
    if (!element) return;

    const previousValue = element.value;

    const firstLabel =
      id === "block" ? "Selecione" : "Todos os blocos";

    element.innerHTML =
      `<option value="">${firstLabel}</option>` +
      blocks.map(block => `
        <option value="${esc(block.id)}">
          ${esc(block.name)}
        </option>
      `).join("");

    if (blocks.some(block => block.id === previousValue)) {
      element.value = previousValue;
    }
  });
}

function fillQuadras() {
  const select = $("quadra");
  if (!select) return;

  const blockId = $("block")?.value || "";
  const previousValue = select.value;

  const availableYards = yards.filter(yard =>
    !blockId || yard.block_id === blockId
  );

  select.innerHTML = availableYards.map(yard => {
    const count = countInYard(yard.id);
    const status = getYardStatus(count);

    return `
      <option
        value="${esc(yard.id)}"
        ${count >= CAPACIDADE_MAXIMA ? "disabled" : ""}
      >
        ${esc(yard.name)} — ${count}/40 (${status.label})
      </option>
    `;
  }).join("");

  const previousYard = availableYards.find(
    yard => yard.id === previousValue
  );

  if (
    previousYard &&
    countInYard(previousYard.id) < CAPACIDADE_MAXIMA
  ) {
    select.value = previousValue;
  }

  if (!select.value) {
    const firstAvailable = availableYards.find(
      yard => countInYard(yard.id) < CAPACIDADE_MAXIMA
    );

    if (firstAvailable) {
      select.value = firstAvailable.id;
    }
  }
}

/* =====================================================
   DASHBOARD EXECUTIVO
===================================================== */

function renderDashboard() {
  const totalCapacity =
    yards.length * CAPACIDADE_PADRAO;

  const maxCapacity =
    yards.length * CAPACIDADE_MAXIMA;

  const occupied = units.length;
  const available = totalCapacity - occupied;

  const percentage = totalCapacity
    ? occupied / totalCapacity * 100
    : 0;

  const warningYards = yards.filter(yard => {
    const count = countInYard(yard.id);

    return count >= CAPACIDADE_PADRAO &&
      count < CAPACIDADE_MAXIMA;
  });

  const criticalYards = yards.filter(
    yard => countInYard(yard.id) >= CAPACIDADE_MAXIMA
  );

  if ($("dashCapacity")) {
    $("dashCapacity").textContent = numberBR(totalCapacity);
  }

  if ($("dashAvailable")) {
    $("dashAvailable").textContent =
      numberBR(available);
  }

  if ($("dashPercent")) {
    $("dashPercent").textContent =
      `${percentage.toFixed(1).replace(".", ",")}%`;
  }

  if ($("dashOccupancyText")) {
    $("dashOccupancyText").textContent =
      `${numberBR(occupied)} de ${numberBR(totalCapacity)} posições padrão ocupadas`;
  }

  if ($("dashOccupancyBar")) {
    $("dashOccupancyBar").style.width =
      `${Math.min(100, Math.max(0, percentage))}%`;
  }

  if ($("dashOccupiedLegend")) {
    $("dashOccupiedLegend").textContent =
      `Ocupado: ${numberBR(occupied)}`;
  }

  if ($("dashFreeLegend")) {
    $("dashFreeLegend").textContent =
      `Disponível: ${numberBR(Math.max(0, available))}`;
  }

  if ($("dashWarning")) {
    $("dashWarning").textContent =
      numberBR(warningYards.length);
  }

  if ($("dashCritical")) {
    $("dashCritical").textContent =
      numberBR(criticalYards.length);
  }

  if ($("dashMaxCapacity")) {
    $("dashMaxCapacity").textContent =
      numberBR(maxCapacity);
  }

  renderBlockOccupancy();
  renderCriticalYards();
}

/* =====================================================
   OCUPAÇÃO POR BLOCO
===================================================== */

function renderBlockOccupancy() {
  const container = $("blockOccupancy");
  if (!container) return;

  if (!blocks.length) {
    container.innerHTML =
      '<p class="empty">Nenhum bloco cadastrado.</p>';
    return;
  }

  container.innerHTML = blocks.map(block => {
    const blockYards = yards.filter(
      yard => yard.block_id === block.id
    );

    const blockUnits = units.filter(
      unit => unit.block_id === block.id
    );

    const capacity =
      blockYards.length * CAPACIDADE_PADRAO;

    const occupied = blockUnits.length;

    const percentage = capacity
      ? occupied / capacity * 100
      : 0;

    return `
      <div class="block-row">
        <div class="block-row-head">
          <strong>${esc(block.name)}</strong>
          <span>
            ${numberBR(occupied)} / ${numberBR(capacity)}
          </span>
        </div>

        <div class="block-track">
          <div class="block-fill"
            style="width:${Math.min(100, percentage)}%">
          </div>
        </div>

        <small>
          ${percentage.toFixed(1).replace(".", ",")}% ocupado
          • ${blockYards.length} quadras
        </small>
      </div>
    `;
  }).join("");
}

/* =====================================================
   QUADRAS QUE EXIGEM ATENÇÃO
===================================================== */

function renderCriticalYards() {
  const container = $("criticalYards");
  if (!container) return;

  const attention = yards
    .map(yard => ({
      yard,
      count: countInYard(yard.id)
    }))
    .filter(item =>
      item.count >= CAPACIDADE_PADRAO
    )
    .sort((a, b) => b.count - a.count);

  if (!attention.length) {
    container.innerHTML = `
      <div class="empty">
        Nenhuma quadra atingiu a capacidade padrão de 32 containers.
      </div>
    `;
    return;
  }

  container.innerHTML = attention.map(item => {
    const status = getYardStatus(item.count);

    return `
      <div class="critical-item">
        <div>
          <strong>
            ${esc(getBlockName(item.yard.block_id))}
          </strong>
          <span>${esc(item.yard.name)}</span>
        </div>

        <div>
          <strong>${item.count}/40</strong>
          <span class="${status.className}">
            ${status.label}
          </span>
        </div>
      </div>
    `;
  }).join("");
}

/* =====================================================
   TABELA DE CONTAINERS
===================================================== */

function renderTables() {
  const recentRows = $("recentRows");

  if (recentRows) {
    recentRows.innerHTML = units.slice(0, 8).map(unit => `
      <tr>
        <td>
          <b>
            ${String(unit.stack_position || "—").padStart(2, "0")}
            - ${esc(unit.container_no)}
          </b>
        </td>

        <td>${esc(unit.booking || "—")}</td>
        <td>${esc(unit.vessel || "—")}</td>
        <td>${esc(getLocation(unit))}</td>
        <td>${esc(unit.instruction || "—")}</td>
      </tr>
    `).join("") || `
      <tr>
        <td colspan="5" class="empty">
          Nenhuma unidade cadastrada.
        </td>
      </tr>
    `;
  }

  const searchTerm = normalize($("search")?.value);
  const blockFilter = $("filterBlock")?.value || "";

  const filteredUnits = units.filter(unit => {
    const searchable = [
      unit.container_no,
      unit.booking,
      unit.vessel,
      unit.instruction,
      unit.stack_position
    ].join(" ").toLowerCase();

    return searchable.includes(searchTerm) &&
      (!blockFilter || unit.block_id === blockFilter);
  });

  const allRows = $("allRows");
  if (!allRows) return;

  allRows.innerHTML = filteredUnits.map(unit => `
    <tr>
      <td>
        <b>
          ${String(unit.stack_position || "—").padStart(2, "0")}
          - ${esc(unit.container_no)}
        </b>
      </td>

      <td>${esc(unit.booking || "—")}</td>
      <td>${esc(unit.vessel || "—")}</td>
      <td>${esc(getLocation(unit))}</td>
      <td>${esc(unit.instruction || "—")}</td>

      <td>
        ${canOperateYard() ? `
          <div class="row-actions">
            <button class="ghost" type="button"
              data-move="${esc(unit.id)}">
              Mover
            </button>

            <button class="ghost" type="button"
              data-delete="${esc(unit.id)}">
              Excluir
            </button>

            <button class="ghost" type="button"
              data-delete-booking="${esc(unit.booking || "")}">
              Excluir booking
            </button>
          </div>
        ` : `
          <span class="muted">Somente consulta</span>
        `}
      </td>
    </tr>
  `).join("") || `
    <tr>
      <td colspan="6" class="empty">
        Nenhuma unidade encontrada.
      </td>
    </tr>
  `;
}

/* =====================================================
   MAPA DO PÁTIO E ORDEM DE EMPILHAMENTO
===================================================== */

function renderYard() {
  const container = $("yardGrid");
  if (!container) return;

  const blockId = $("blockFilter")?.value || "";

  const filteredYards = yards.filter(
    yard => !blockId || yard.block_id === blockId
  );

  container.innerHTML = filteredYards.map(yard => {
    const yardUnits = units
      .filter(unit => unit.slot_id === yard.id)
      .sort((a, b) =>
        Number(a.stack_position || 99) -
        Number(b.stack_position || 99)
      );

    const count = yardUnits.length;

    const percentage =
      count / CAPACIDADE_PADRAO * 100;

    const status = getYardStatus(count);

    const stackList = yardUnits.length
      ? yardUnits.map(unit => `
          <div class="critical-item">
            <strong>
              ${String(unit.stack_position || "—").padStart(2, "0")}
            </strong>
            <span>${esc(unit.container_no)}</span>
          </div>
        `).join("")
      : `<small>Nenhum container nesta quadra.</small>`;

    return `
      <article class="yard-card">
        <h3>
          ${esc(getBlockName(yard.block_id))}
          • ${esc(yard.name)}
        </h3>

        <small>
          ${count} container(s) • Padrão: 32 • Máximo: 40
        </small>

        <div class="occupancy">
          <span style="width:${Math.min(100, percentage)}%"></span>
        </div>

        <small class="${status.className}">
          ${status.label} • ${count}/40 ocupados
        </small>

        <div style="margin-top:12px">
          <strong>Ordem de empilhamento</strong>
          ${stackList}
        </div>

        ${canOperateYard() ? `
          <button class="ghost" type="button"
            data-delete-yard="${esc(yard.id)}"
            style="margin-top:12px">
            Excluir todos desta quadra
          </button>
        ` : ""}
      </article>
    `;
  }).join("") || `
    <div class="empty">Nenhuma quadra encontrada.</div>
  `;
}

/* =====================================================
   CADASTRO DE CONTAINER
===================================================== */

function openModal() {
  if (!requireOperation()) return;

  const dialog = $("containerDialog");
  if (!dialog) return;

  $("containerForm")?.reset();
  msg("formMsg", "");

  fillBlockSelects();
  fillQuadras();

  if (blocks.length) {
    $("block").value = blocks[0].id;
    fillQuadras();
  }

  dialog.showModal();
}

async function saveContainer(event) {
  event.preventDefault();

  if (!requireOperation()) return;

  if (!supabaseClient || !currentUser) {
    msg(
      "formMsg",
      "Sessão não conectada. Faça login novamente."
    );
    return;
  }

  const containerNo =
    $("cntr").value.trim().toUpperCase();

  const blockId = $("block").value;
  const slotId = $("quadra").value;

  if (!containerNo || !blockId || !slotId) {
    msg("formMsg", "Preencha container, bloco e quadra.");
    return;
  }

  const targetYard = yards.find(
    yard => yard.id === slotId
  );

  if (!targetYard || targetYard.block_id !== blockId) {
    msg(
      "formMsg",
      "A quadra selecionada não pertence ao bloco escolhido."
    );
    return;
  }

  const occupied = countInYard(slotId);

  if (occupied >= CAPACIDADE_MAXIMA) {
    msg(
      "formMsg",
      "Quadra lotada! O limite máximo é 40 containers."
    );
    return;
  }

  if (occupied >= CAPACIDADE_PADRAO) {
    const confirmed = confirm(
      `ATENÇÃO!\n\nEsta quadra possui ${occupied} containers.\n` +
      `Capacidade padrão: 32.\nCapacidade máxima: 40.\n\n` +
      `Deseja utilizar uma posição excepcional?`
    );

    if (!confirmed) return;
  }

  const stackPosition = findFreePosition(slotId);

  if (!stackPosition) {
    msg("formMsg", "Não há posições livres nesta quadra.");
    return;
  }

  const row = {
    container_no: containerNo,
    booking: $("booking").value.trim(),
    vessel: $("vessel").value.trim(),
    instruction: $("instruction").value.trim(),
    block_id: blockId,
    slot_id: slotId,
    stack_position: stackPosition,
    created_by: currentUser.id
  };

  const submitButton =
    $("containerForm")?.querySelector('[type="submit"]');

  if (submitButton) submitButton.disabled = true;

  try {
    const { error } = await supabaseClient
      .from("containers")
      .insert(row);

    if (error) throw error;

    $("containerDialog").close();
    $("containerForm").reset();

    await loadData();

    alert(
      `Container cadastrado com sucesso!\n\n` +
      `Posição de empilhamento: ${String(stackPosition).padStart(2, "0")}`
    );

  } catch (error) {
    console.error("Erro ao cadastrar:", error);

    msg(
      "formMsg",
      "Erro ao cadastrar: " + error.message
    );

  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

/* =====================================================
   MOVIMENTAÇÃO DE CONTAINER
===================================================== */

async function moveUnit(id) {
  if (!requireOperation()) return;

  const unit = units.find(item => item.id === id);
  if (!unit) return;

  const targetName = prompt(
    "Informe a nova quadra dentro do mesmo bloco.\n\n" +
    "Exemplo: QUADRA 04"
  );

  if (!targetName) return;

  const targetYard = yards.find(yard =>
    yard.block_id === unit.block_id &&
    normalize(yard.name) === normalize(targetName)
  );

  if (!targetYard) {
    alert("Quadra não encontrada nesse bloco.");
    return;
  }

  if (targetYard.id === unit.slot_id) {
    alert("O container já está nesta quadra.");
    return;
  }

  const occupied = units.filter(item =>
    item.slot_id === targetYard.id &&
    item.id !== unit.id
  ).length;

  if (occupied >= CAPACIDADE_MAXIMA) {
    alert(
      "Movimentação bloqueada!\n" +
      "A quadra já atingiu 40 containers."
    );
    return;
  }

  if (occupied >= CAPACIDADE_PADRAO) {
    const confirmed = confirm(
      `ATENÇÃO!\n\nA quadra de destino possui ${occupied} containers.\n` +
      `Deseja utilizar uma posição excepcional?`
    );

    if (!confirmed) return;
  }

  const newPosition =
    findFreePosition(targetYard.id, unit.id);

  if (!newPosition) {
    alert("Não existe posição livre na quadra de destino.");
    return;
  }

  const { error } = await supabaseClient
    .from("containers")
    .update({
      slot_id: targetYard.id,
      stack_position: newPosition
    })
    .eq("id", id);

  if (error) {
    alert("Erro ao movimentar container:\n" + error.message);
    return;
  }

  await loadData();

  alert(
    `Container movimentado com sucesso!\n\n` +
    `Nova quadra: ${targetYard.name}\n` +
    `Nova posição: ${String(newPosition).padStart(2, "0")}`
  );
}

/* =====================================================
   EXCLUSÃO SEGURA E HISTÓRICO / BACKUP
===================================================== */

function ensureHistoryPanel() {
  const reports = $("reports");

  if (!reports || $("historyPanel")) return;

  const panel = document.createElement("div");

  panel.id = "historyPanel";
  panel.className = "panel";
  panel.style.marginTop = "18px";

  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Histórico / Backup</h2>
        <p>
          Containers removidos ficam guardados aqui
          e podem ser restaurados por usuários operacionais.
        </p>
      </div>

      <button type="button" class="ghost" id="refreshHistory">
        Atualizar histórico
      </button>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Container</th>
            <th>Booking</th>
            <th>Bloco / Quadra</th>
            <th>Data da exclusão</th>
            <th>Ação</th>
          </tr>
        </thead>

        <tbody id="historyRows">
          <tr>
            <td colspan="5" class="empty">
              Carregando histórico...
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  `;

  reports.appendChild(panel);

  $("refreshHistory")?.addEventListener(
    "click",
    renderHistory
  );
}

async function saveHistoryAndRemove(rows, reason) {
  if (!requireOperation()) {
    throw new Error("Operação não autorizada.");
  }

  if (!rows.length) return;

  const historyRows = rows.map(unit => ({
    container_id: unit.id,
    action: reason,
    old_data: unit,
    new_data: {
      status: "removed",
      removal_reason: reason
    },
    changed_by: currentUser.id
  }));

  const { error: historyError } = await supabaseClient
    .from("container_history")
    .insert(historyRows);

  if (historyError) {
    throw new Error(
      "Não foi possível criar o backup: " +
      historyError.message
    );
  }

  const ids = rows.map(unit => unit.id);

  const { error: updateError } = await supabaseClient
    .from("containers")
    .update({ status: "removed" })
    .in("id", ids);

  if (updateError) {
    throw new Error(
      "O backup foi criado, mas a exclusão não foi concluída: " +
      updateError.message
    );
  }
}

async function deleteContainer(id) {
  if (!requireOperation()) return;

  const unit = units.find(item => item.id === id);
  if (!unit) return;

  if (!confirm(
    `Confirma a exclusão do container ${unit.container_no}?\n\n` +
    "O registro será retirado do pátio, mas ficará salvo no Histórico / Backup."
  )) return;

  try {
    await saveHistoryAndRemove(
      [unit],
      "delete_container"
    );

    await loadData();

    alert("Container removido e backup salvo com sucesso.");

  } catch (error) {
    console.error(error);
    alert(error.message);
  }
}

async function deleteYard(slotId) {
  if (!requireOperation()) return;

  const yard = yards.find(item => item.id === slotId);
  if (!yard) return;

  const rows = units.filter(
    unit => unit.slot_id === slotId
  );

  if (!rows.length) {
    alert("Esta quadra já está vazia.");
    return;
  }

  if (!confirm(
    `ATENÇÃO: deseja excluir os ${rows.length} containers da ${yard.name}?\n\n` +
    "Todos serão guardados no Histórico / Backup."
  )) return;

  try {
    await saveHistoryAndRemove(rows, "delete_yard");

    await loadData();

    alert(
      `${rows.length} container(s) removido(s). Backup salvo.`
    );

  } catch (error) {
    console.error(error);
    alert(error.message);
  }
}

async function deleteBooking(booking) {
  if (!requireOperation()) return;

  const key = String(booking || "").trim();

  if (!key) {
    alert("Este container não possui booking informado.");
    return;
  }

  const rows = units.filter(unit =>
    normalize(unit.booking) === normalize(key)
  );

  if (!rows.length) return;

  if (!confirm(
    `Confirma excluir a reserva ${key} COMPLETA?\n\n` +
    `${rows.length} container(s) serão retirados do pátio e guardados no Histórico / Backup.`
  )) return;

  try {
    await saveHistoryAndRemove(
      rows,
      "delete_booking"
    );

    await loadData();

    alert(
      `Reserva ${key} removida. Backup de ${rows.length} container(s) salvo.`
    );

  } catch (error) {
    console.error(error);
    alert(error.message);
  }
}

async function renderHistory() {
  ensureHistoryPanel();

  const tbody = $("historyRows");

  if (!tbody || !supabaseClient || !currentUser) return;

  tbody.innerHTML =
    '<tr><td colspan="5" class="empty">Carregando histórico...</td></tr>';

  try {
    const { data, error } = await supabaseClient
      .from("containers")
      .select("*")
      .eq("status", "removed")
      .order("updated_at", { ascending: false });

    if (error) throw error;

    const archived = data || [];

    tbody.innerHTML = archived.map(unit => {
      const block = getBlockName(unit.block_id);
      const yard = getYardName(unit.slot_id);

      const date = unit.updated_at
        ? new Date(unit.updated_at).toLocaleString("pt-BR")
        : "—";

      return `
        <tr>
          <td><b>${esc(unit.container_no)}</b></td>
          <td>${esc(unit.booking || "—")}</td>
          <td>${esc(block)} / ${esc(yard)}</td>
          <td>${esc(date)}</td>

          <td>
            ${canOperateYard() ? `
              <button class="ghost" type="button"
                data-restore="${esc(unit.id)}">
                Restaurar
              </button>
            ` : `
              <span class="muted">Somente consulta</span>
            `}
          </td>
        </tr>
      `;
    }).join("") || `
      <tr>
        <td colspan="5" class="empty">
          Nenhum container no backup.
        </td>
      </tr>
    `;

  } catch (error) {
    console.error(error);

    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty">
          Erro ao carregar histórico: ${esc(error.message)}
        </td>
      </tr>
    `;
  }
}

async function restoreContainer(id) {
  if (!requireOperation()) return;

  try {
    const { data: unit, error: readError } =
      await supabaseClient
        .from("containers")
        .select("*")
        .eq("id", id)
        .eq("status", "removed")
        .single();

    if (readError) throw readError;

    const yard = yards.find(
      item => item.id === unit.slot_id
    );

    if (!yard) {
      throw new Error(
        "A quadra original não foi encontrada."
      );
    }

    const occupied = countInYard(yard.id);

    if (occupied >= CAPACIDADE_MAXIMA) {
      throw new Error(
        "A quadra original está lotada (40/40). Libere uma posição antes de restaurar."
      );
    }

    if (
      occupied >= CAPACIDADE_PADRAO &&
      !confirm(
        `A quadra possui ${occupied} containers. ` +
        `Deseja restaurar acima da capacidade padrão de 32?`
      )
    ) return;

    const position = findFreePosition(yard.id);

    if (!position) {
      throw new Error(
        "Não existe posição livre para restauração."
      );
    }

    const { error: historyError } =
      await supabaseClient
        .from("container_history")
        .insert({
          container_id: unit.id,
          action: "restore_container",
          old_data: unit,
          new_data: {
            status: "in_yard",
            slot_id: yard.id,
            stack_position: position
          },
          changed_by: currentUser.id
        });

    if (historyError) throw historyError;

    const { error: updateError } =
      await supabaseClient
        .from("containers")
        .update({
          status: "in_yard",
          slot_id: yard.id,
          block_id: yard.block_id,
          stack_position: position
        })
        .eq("id", unit.id);

    if (updateError) throw updateError;

    await loadData();
    await renderHistory();

    alert(
      `Container ${unit.container_no} restaurado na posição ` +
      `${String(position).padStart(2, "0")}.`
    );

  } catch (error) {
    console.error(error);

    alert(
      "Não foi possível restaurar: " + error.message
    );
  }
}

/* =====================================================
   EXPORTAÇÃO EXCEL PROFISSIONAL
===================================================== */

async function exportXlsx() {
  try {
    if (!units.length) {
      alert("Não existem containers para exportar.");
      return;
    }

    await ensureExcelLibrary();

    const workbook = new ExcelJS.Workbook();

    workbook.creator = "3ALOG";
    workbook.subject = "Controle Inteligente de Pátio";
    workbook.title = "Relatório Operacional de Containers";
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet(
      "Controle de Pátio",
      {
        views: [{ state: "frozen", ySplit: 7 }]
      }
    );

    worksheet.columns = [
      { key: "position", width: 12 },
      { key: "container", width: 21 },
      { key: "booking", width: 23 },
      { key: "instruction", width: 30 },
      { key: "vessel", width: 23 },
      { key: "block", width: 18 },
      { key: "yard", width: 18 }
    ];

    const logo = await getLogoDataUrl();

    worksheet.mergeCells("A1:B3");
    worksheet.mergeCells("C1:G2");

    worksheet.getCell("C1").value =
      "3ALOG | CONTROLE INTELIGENTE DE PÁTIO";

    worksheet.getCell("C1").font = {
      bold: true,
      size: 18,
      color: { argb: "FFFFFFFF" }
    };

    worksheet.getCell("C1").alignment = {
      vertical: "middle",
      horizontal: "left"
    };

    worksheet.getCell("C1").fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF102B4E" }
    };

    worksheet.getCell("A1").fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF102B4E" }
    };

    worksheet.getRow(1).height = 24;
    worksheet.getRow(2).height = 24;
    worksheet.getRow(3).height = 20;

    if (logo) {
      const imageId = workbook.addImage({
        base64: logo,
        extension: "png"
      });

      worksheet.addImage(imageId, {
        tl: { col: 0.15, row: 0.15 },
        ext: { width: 115, height: 55 }
      });
    }

    worksheet.mergeCells("A4:G4");

    worksheet.getCell("A4").value =
      `RELATÓRIO OPERACIONAL • ${new Date().toLocaleString("pt-BR")}`;

    worksheet.getCell("A4").font = {
      bold: true,
      size: 10,
      color: { argb: "FF52647A" }
    };

    worksheet.mergeCells("A5:G5");

    worksheet.getCell("A5").value =
      `Containers ativos: ${units.length} | Quadras: ${yards.length} | Capacidade padrão: ${yards.length * CAPACIDADE_PADRAO}`;

    worksheet.getCell("A5").font = {
      bold: true,
      size: 11,
      color: { argb: "FF1769AA" }
    };

    worksheet.addRow([]);

    const header = worksheet.addRow([
      "POSIÇÃO",
      "CONTAINER",
      "BOOKING",
      "INSTRUÇÃO",
      "NAVIO",
      "BLOCO",
      "QUADRA"
    ]);

    header.height = 27;

    header.eachCell(cell => {
      cell.font = {
        bold: true,
        color: { argb: "FFFFFFFF" },
        size: 10
      };

      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF1769AA" }
      };

      cell.alignment = {
        vertical: "middle",
        horizontal: "center"
      };

      cell.border = {
        bottom: {
          style: "medium",
          color: { argb: "FF102B4E" }
        }
      };
    });

    getReportUnits().forEach(unit => {
      const row = worksheet.addRow([
        unit.stack_position || "—",
        unit.container_no || "",
        unit.booking || "",
        unit.instruction || "",
        unit.vessel || "",
        getBlockName(unit.block_id),
        getYardName(unit.slot_id)
      ]);

      row.height = 23;

      row.eachCell((cell, columnNumber) => {
        cell.font = { size: 10 };

        cell.alignment = {
          vertical: "middle",
          horizontal: columnNumber === 1 ? "center" : "left",
          wrapText: true
        };

        cell.border = {
          bottom: {
            style: "hair",
            color: { argb: "FFDCE4ED" }
          }
        };

        if (row.number % 2 === 0) {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF1F5FA" }
          };
        }
      });
    });

    worksheet.autoFilter = {
      from: "A7",
      to: "G7"
    };

    worksheet.pageSetup = {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      paperSize: 9,
      horizontalDpi: 300,
      verticalDpi: 300
    };

    worksheet.headerFooter.oddFooter =
      "&C3ALOG • Controle Inteligente de Pátio";

    const buffer = await workbook.xlsx.writeBuffer();

    downloadBlob(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }),
      "3ALOG_controle_patio.xlsx"
    );

  } catch (error) {
    console.error("Erro na exportação Excel:", error);

    alert(
      "Não foi possível gerar o Excel:\n" +
      error.message
    );
  }
}

/* =====================================================
   EXPORTAÇÃO PDF PROFISSIONAL
===================================================== */

async function exportPdf() {
  try {
    if (!units.length) {
      alert("Não existem containers para exportar.");
      return;
    }

    if (!window.jspdf) {
      throw new Error("Biblioteca PDF não carregada.");
    }

    await ensurePdfTableLibrary();

    const { jsPDF } = window.jspdf;

    const doc = new jsPDF({
      orientation: "landscape",
      unit: "mm",
      format: "a4"
    });

    const logo = await getLogoDataUrl();

    if (logo) {
      doc.addImage(
        logo,
        "PNG",
        14,
        8,
        35,
        17
      );
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(18);

    doc.text(
      "3ALOG | CONTROLE INTELIGENTE DE PÁTIO",
      55,
      17
    );

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);

    doc.text(
      "RELATÓRIO OPERACIONAL DE CONTAINERS",
      55,
      24
    );

    doc.setDrawColor(23, 105, 170);
    doc.setLineWidth(0.8);

    doc.line(14, 30, 283, 30);

    doc.setFontSize(9);

    doc.text(
      `Emissão: ${new Date().toLocaleString("pt-BR")}`,
      14,
      37
    );

    doc.text(
      `Containers ativos: ${units.length}`,
      100,
      37
    );

    doc.text(
      `Quadras cadastradas: ${yards.length}`,
      175,
      37
    );

    const rows = getReportUnits().map(unit => [
      String(unit.stack_position || "—").padStart(2, "0"),
      unit.container_no || "",
      unit.booking || "",
      unit.instruction || "",
      unit.vessel || "",
      getBlockName(unit.block_id),
      getYardName(unit.slot_id)
    ]);

    doc.autoTable({
      startY: 43,

      head: [[
        "POS.",
        "CONTAINER",
        "BOOKING",
        "INSTRUÇÃO",
        "NAVIO",
        "BLOCO",
        "QUADRA"
      ]],

      body: rows,

      theme: "grid",

      styles: {
        font: "helvetica",
        fontSize: 8,
        cellPadding: 2.5,
        overflow: "linebreak",
        valign: "middle",
        lineColor: [220, 228, 237],
        lineWidth: 0.15
      },

      headStyles: {
        fillColor: [23, 105, 170],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        halign: "center"
      },

      alternateRowStyles: {
        fillColor: [241, 245, 250]
      },

      columnStyles: {
        0: { cellWidth: 13, halign: "center" },
        1: { cellWidth: 31 },
        2: { cellWidth: 31 },
        3: { cellWidth: 54 },
        4: { cellWidth: 39 },
        5: { cellWidth: 27 },
        6: { cellWidth: 27 }
      },

      margin: {
        left: 14,
        right: 14,
        bottom: 17
      },

      didDrawPage: function () {
        const pageCount = doc.internal.getNumberOfPages();
        const page = doc.internal.getCurrentPageInfo().pageNumber;

        doc.setFontSize(8);
        doc.setTextColor(100, 110, 125);

        doc.text(
          "3ALOG • CONTROLE INTELIGENTE DE PÁTIO",
          14,
          200
        );

        doc.text(
          `Página ${page} de ${pageCount}`,
          283,
          200,
          { align: "right" }
        );
      }
    });

    doc.save("3ALOG_controle_patio.pdf");

  } catch (error) {
    console.error("Erro na exportação PDF:", error);

    alert(
      "Não foi possível gerar o PDF:\n" +
      error.message
    );
  }
}

/* =====================================================
   GESTÃO DE USUÁRIOS
===================================================== */

function ensureUserRoleField() {
  const form = $("createUserForm");

  if (!form || $("newUserRole")) return;

  const usernameInput = $("newUsername");
  const usernameLabel = usernameInput?.closest("label");

  const label = document.createElement("label");

  label.innerHTML = `
    Perfil de acesso *
    <select id="newUserRole" required>
      <option value="conferente">Conferente</option>
      <option value="admin">Administrador</option>
      <option value="diretoria">Diretoria</option>
      <option value="gestao">Gestão</option>
      <option value="operador">Operador</option>
      <option value="atendimento">Atendimento</option>
      <option value="transporte">Transporte</option>
    </select>
  `;

  if (usernameLabel?.nextSibling) {
    usernameLabel.after(label);
  } else {
    form.appendChild(label);
  }
}

function ensureUsersActionsHeader() {
  const table = $("usersRows")?.closest("table");
  const headerRow = table?.querySelector("thead tr");

  if (!headerRow) return;

  if (
    ![...headerRow.cells].some(
      cell => normalize(cell.textContent) === "ações"
    )
  ) {
    const th = document.createElement("th");
    th.textContent = "Ações";
    headerRow.appendChild(th);
  }
}

async function getFunctionErrorMessage(error) {
  let detail =
    error?.message || "Erro desconhecido.";

  const context = error?.context;

  if (
    context &&
    typeof context.clone === "function"
  ) {
    try {
      const raw = await context.clone().text();

      if (raw) {
        try {
          const body = JSON.parse(raw);

          detail =
            body.error ||
            body.message ||
            body.msg ||
            JSON.stringify(body);

        } catch {
          detail = raw;
        }
      }

      if (context.status) {
        detail = `HTTP ${context.status}: ${detail}`;
      }

    } catch (readError) {
      console.warn(
        "Não foi possível ler a resposta da Edge Function:",
        readError
      );
    }
  }

  return detail;
}

async function createCollaborator(event) {
  event.preventDefault();

  if (!requireManagement()) return;

  const full_name =
    $("newUserName")?.value.trim() || "";

  const username =
    $("newUsername")?.value.trim().toLowerCase() || "";

  const password =
    $("newUserPassword")?.value || "";

  const role =
    $("newUserRole")?.value || "conferente";

  if (full_name.length < 3) {
    msg("createUserMsg", "Informe o nome completo.");
    return;
  }

  if (!/^3alog\.[a-z0-9._-]+$/.test(username)) {
    msg("createUserMsg", "Use o padrão 3alog.nome.");
    return;
  }

  if (password.length < 8) {
    msg(
      "createUserMsg",
      "A senha precisa ter pelo menos 8 caracteres."
    );
    return;
  }

  if (!Object.prototype.hasOwnProperty.call(ROLE_LABELS, role)) {
    msg("createUserMsg", "Perfil de acesso inválido.");
    return;
  }

  const button =
    $("createUserForm")?.querySelector('[type="submit"]');

  if (button) button.disabled = true;

  msg("createUserMsg", "Criando usuário...");

  try {
    const { data, error } =
      await supabaseClient.functions.invoke(
        "admin-create-user",
        {
          body: {
            username,
            full_name,
            password,
            role
          }
        }
      );

    if (error) {
      throw new Error(
        await getFunctionErrorMessage(error)
      );
    }

    if (data?.error) {
      throw new Error(data.error);
    }

    $("createUserForm")?.reset();

    msg(
      "createUserMsg",
      data?.message || "Usuário criado com sucesso!"
    );

    await loadUsers();

  } catch (error) {
    console.error(
      "Erro detalhado ao criar usuário:",
      error
    );

    msg(
      "createUserMsg",
      "Não foi possível criar o usuário: " +
      error.message
    );

  } finally {
    if (button) button.disabled = false;
  }
}

/* =====================================================
   DESATIVAÇÃO DE USUÁRIO
===================================================== */

async function deactivateUser(userId, userName) {
  if (!requireManagement()) return;

  if (userId === currentUser?.id) {
    alert("Você não pode desativar seu próprio acesso.");
    return;
  }

  if (!confirm(
    `Confirma desativar o acesso de ${userName}?\n\n` +
    "O usuário não poderá mais entrar no sistema.\n" +
    "O histórico operacional será preservado."
  )) return;

  try {
    const { data, error } =
      await supabaseClient.functions.invoke(
        "admin-delete-user",
        {
          body: {
            user_id: userId
          }
        }
      );

    if (error) {
      throw new Error(
        await getFunctionErrorMessage(error)
      );
    }

    if (data?.error) {
      throw new Error(data.error);
    }

    alert(
      data?.message ||
      "Usuário desativado com sucesso."
    );

    await loadUsers();

  } catch (error) {
    console.error("Erro ao desativar usuário:", error);

    alert(
      "Não foi possível desativar o usuário:\n" +
      error.message
    );
  }
}

async function loadUsers() {
  const tbody = $("usersRows");

  if (!tbody || !canManageUsers()) return;

  ensureUsersActionsHeader();

  tbody.innerHTML =
    '<tr><td colspan="5" class="empty">Carregando usuários...</td></tr>';

  msg("usersMsg", "");

  try {
    const { data, error } = await supabaseClient
      .from("profiles")
      .select("id, full_name, username, role, active")
      .order("full_name");

    if (error) throw error;

    const users = data || [];

    tbody.innerHTML = users.map(user => `
      <tr>
        <td>
          <strong>${esc(user.full_name || "—")}</strong>
        </td>

        <td>
          ${esc(user.username || "Administrador por e-mail")}
        </td>

        <td>
          ${esc(getRoleLabel(user.role))}
        </td>

        <td>
          <span class="${
            user.active
              ? "status-normal"
              : "status-critical"
          }">
            ${user.active ? "Ativo" : "Inativo"}
          </span>
        </td>

        <td>
          ${
            user.active &&
            user.id !== currentUser.id
              ? `
                <button
                  class="ghost"
                  type="button"
                  data-deactivate-user="${esc(user.id)}"
                  data-user-name="${esc(user.full_name || user.username || "Usuário")}"
                >
                  Desativar
                </button>
              `
              : user.id === currentUser.id
                ? '<span class="muted">Sessão atual</span>'
                : '<span class="muted">Desativado</span>'
          }
        </td>
      </tr>
    `).join("") || `
      <tr>
        <td colspan="5" class="empty">
          Nenhum usuário encontrado.
        </td>
      </tr>
    `;

    msg(
      "usersMsg",
      `${users.length} usuário(s) encontrado(s).`
    );

  } catch (error) {
    console.error("Erro ao listar usuários:", error);

    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty">
          Erro ao carregar usuários: ${esc(error.message)}
        </td>
      </tr>
    `;
  }
}

/* =====================================================
   AUDITORIA COMPLETA
===================================================== */

function auditSnapshotValue(snapshot, keys) {
  if (!snapshot || typeof snapshot !== "object") {
    return "";
  }

  for (const key of keys) {
    if (
      snapshot[key] !== undefined &&
      snapshot[key] !== null
    ) {
      return snapshot[key];
    }
  }

  return "";
}

function auditLocationParts(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return {
      block: "—",
      yard: "—",
      position: "—"
    };
  }

  const blockId =
    auditSnapshotValue(snapshot, ["block_id"]);

  const slotId =
    auditSnapshotValue(snapshot, ["slot_id"]);

  const position =
    auditSnapshotValue(snapshot, [
      "stack_position",
      "position"
    ]);

  return {
    block: blockId
      ? getBlockName(blockId)
      : "—",

    yard: slotId
      ? getYardName(slotId)
      : "—",

    position: position
      ? String(position).padStart(2, "0")
      : "—"
  };
}

function auditLocation(snapshot) {
  const parts = auditLocationParts(snapshot);

  if (
    parts.block === "—" &&
    parts.yard === "—" &&
    parts.position === "—"
  ) return "—";

  return [
    parts.block,
    parts.yard,
    parts.position !== "—"
      ? `Pos. ${parts.position}`
      : ""
  ].filter(Boolean).join(" / ");
}

function auditActionLabel(action) {
  const value = String(action || "").toUpperCase();

  const labels = {
    INSERT: "CADASTRO",
    UPDATE: "ALTERAÇÃO",
    DELETE: "EXCLUSÃO",
    CADASTRO: "CADASTRO",
    ALTERAÇÃO: "ALTERAÇÃO",
    MOVIMENTAÇÃO: "MOVIMENTAÇÃO",
    SAÍDA: "SAÍDA",
    RETORNO: "RETORNO",
    EXCLUSÃO: "EXCLUSÃO",
    RESTAURAÇÃO: "RESTAURAÇÃO",
    DELETE_CONTAINER: "EXCLUSÃO",
    DELETE_YARD: "EXCLUSÃO DE QUADRA",
    DELETE_BOOKING: "EXCLUSÃO DE BOOKING",
    RESTORE_CONTAINER: "RESTAURAÇÃO"
  };

  return labels[value] || value || "OPERAÇÃO";
}

function auditContainerNumber(row, containersMap) {
  const oldData = row.old_data || {};
  const newData = row.new_data || {};

  return (
    auditSnapshotValue(newData, [
      "container_no",
      "container_number"
    ]) ||

    auditSnapshotValue(oldData, [
      "container_no",
      "container_number"
    ]) ||

    containersMap[row.container_id]?.container_no ||

    "Não identificado"
  );
}

async function loadAudit() {
  if (!canManageUsers()) return;

  const tbody = $("auditRows");
  if (!tbody) return;

  tbody.innerHTML =
    '<tr><td colspan="10" class="empty">Carregando auditoria...</td></tr>';

  msg("auditMsg", "");

  try {
    const { data: history, error } =
      await supabaseClient
        .from("container_history")
        .select("*")
        .order("changed_at", { ascending: false })
        .limit(2000);

    if (error) throw error;

    const rows = history || [];

    const operatorIds = [
      ...new Set(
        rows.map(row => row.changed_by).filter(Boolean)
      )
    ];

    let operators = [];

    if (operatorIds.length) {
      const { data, error: profileError } =
        await supabaseClient
          .from("profiles")
          .select("id, full_name, username, role")
          .in("id", operatorIds);

      if (profileError) throw profileError;

      operators = data || [];
    }

    const operatorMap = Object.fromEntries(
      operators.map(operator => [
        operator.id,
        operator
      ])
    );

    const containerIds = [
      ...new Set(
        rows.map(row => row.container_id).filter(Boolean)
      )
    ];

    let containerRows = [];

    if (containerIds.length) {
      const { data, error: containerError } =
        await supabaseClient
          .from("containers")
          .select("id, container_no, booking")
          .in("id", containerIds);

      if (containerError) throw containerError;

      containerRows = data || [];
    }

    const containersMap = Object.fromEntries(
      containerRows.map(unit => [
        unit.id,
        unit
      ])
    );

    auditCache = rows.map(row => {
      const oldData = row.old_data || {};
      const newData = row.new_data || {};

      const operator = operatorMap[row.changed_by];

      const container =
        auditContainerNumber(row, containersMap);

      const booking =
        auditSnapshotValue(newData, ["booking"]) ||
        auditSnapshotValue(oldData, ["booking"]) ||
        containersMap[row.container_id]?.booking ||
        "—";

      return {
        ...row,

        operatorName:
          operator?.full_name ||
          operator?.username ||
          "Usuário não identificado",

        operatorUsername:
          operator?.username || "",

        operatorRole:
          getRoleLabel(operator?.role),

        containerNumber: container,
        bookingNumber: booking,

        actionLabel:
          auditActionLabel(row.action),

        oldLocation:
          auditLocation(oldData),

        newLocation:
          auditLocation(newData),

        oldParts:
          auditLocationParts(oldData),

        newParts:
          auditLocationParts(newData)
      };
    });

    fillAuditOperators();
    renderAudit();

    msg(
      "auditMsg",
      `${auditCache.length} registro(s) de auditoria carregado(s).`
    );

  } catch (error) {
    console.error("Erro ao carregar auditoria:", error);

    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="empty">
          Erro ao carregar auditoria: ${esc(error.message)}
        </td>
      </tr>
    `;

    msg(
      "auditMsg",
      "Verifique as permissões da tabela container_history."
    );
  }
}

function fillAuditOperators() {
  const select = $("auditOperatorFilter");
  if (!select) return;

  const previous = select.value;

  const unique = new Map();

  auditCache.forEach(row => {
    if (row.changed_by) {
      unique.set(
        row.changed_by,
        row.operatorName
      );
    }
  });

  select.innerHTML =
    '<option value="">Todos os operadores</option>' +

    [...unique.entries()]
      .sort((a, b) =>
        a[1].localeCompare(b[1], "pt-BR")
      )
      .map(([id, name]) => `
        <option value="${esc(id)}">
          ${esc(name)}
        </option>
      `).join("");

  select.value = previous;
}

function renderAudit() {
  const tbody = $("auditRows");
  if (!tbody) return;

  const containerFilter =
    normalize($("auditContainerFilter")?.value);

  const operatorFilter =
    $("auditOperatorFilter")?.value || "";

  const actionFilter =
    $("auditActionFilter")?.value || "";

  const filtered = auditCache.filter(row => {
    const containerMatch = [
      row.containerNumber,
      row.bookingNumber
    ].join(" ").toLowerCase()
      .includes(containerFilter);

    const operatorMatch =
      !operatorFilter ||
      row.changed_by === operatorFilter;

    const actionMatch =
      !actionFilter ||
      row.actionLabel === actionFilter ||
      String(row.action || "").toUpperCase() === actionFilter;

    return (
      containerMatch &&
      operatorMatch &&
      actionMatch
    );
  });

  tbody.innerHTML = filtered.map(row => {
    const date = row.changed_at
      ? new Date(row.changed_at).toLocaleString("pt-BR")
      : "—";

    return `
      <tr>
        <td>${esc(date)}</td>

        <td>
          <strong>${esc(row.operatorName)}</strong>

          ${
            row.operatorUsername
              ? `<small>${esc(row.operatorUsername)}</small>`
              : ""
          }
        </td>

        <td>${esc(row.operatorRole)}</td>

        <td>${esc(row.actionLabel)}</td>

        <td>
          <strong>${esc(row.containerNumber)}</strong>
        </td>

        <td>${esc(row.bookingNumber)}</td>

        <td>${esc(row.oldParts.block)}</td>
        <td>${esc(row.oldParts.yard)} / ${esc(row.oldParts.position)}</td>

        <td>${esc(row.newParts.block)}</td>
        <td>${esc(row.newParts.yard)} / ${esc(row.newParts.position)}</td>
      </tr>
    `;
  }).join("") || `
    <tr>
      <td colspan="10" class="empty">
        Nenhuma operação encontrada com esses filtros.
      </td>
    </tr>
  `;

  msg(
    "auditMsg",
    `${filtered.length} de ${auditCache.length} operação(ões) exibida(s).`
  );
}

/* =====================================================
   INICIALIZAÇÃO DO SISTEMA
===================================================== */

document.addEventListener("DOMContentLoaded", async () => {

  $("loginForm")?.addEventListener("submit", login);

  $("logout")?.addEventListener("click", logout);

  $("newContainer")?.addEventListener(
    "click",
    openModal
  );

  $("newContainer2")?.addEventListener(
    "click",
    openModal
  );

  $("closeModal")?.addEventListener(
    "click",
    () => $("containerDialog")?.close()
  );

  $("cancelModal")?.addEventListener(
    "click",
    () => $("containerDialog")?.close()
  );

  $("containerForm")?.addEventListener(
    "submit",
    saveContainer
  );

  $("block")?.addEventListener(
    "change",
    fillQuadras
  );

  $("search")?.addEventListener(
    "input",
    renderTables
  );

  $("filterBlock")?.addEventListener(
    "change",
    renderTables
  );

  $("blockFilter")?.addEventListener(
    "change",
    renderYard
  );

  $("exportXlsx")?.addEventListener(
    "click",
    exportXlsx
  );

  $("exportPdf")?.addEventListener(
    "click",
    exportPdf
  );

  $("allRows")?.addEventListener("click", event => {
    const moveButton =
      event.target.closest("[data-move]");

    const deleteButton =
      event.target.closest("[data-delete]");

    const bookingButton =
      event.target.closest("[data-delete-booking]");

    if (moveButton) {
      moveUnit(moveButton.dataset.move);
    }

    if (deleteButton) {
      deleteContainer(deleteButton.dataset.delete);
    }

    if (bookingButton) {
      deleteBooking(
        bookingButton.dataset.deleteBooking
      );
    }
  });

  $("yardGrid")?.addEventListener("click", event => {
    const button =
      event.target.closest("[data-delete-yard]");

    if (button) {
      deleteYard(button.dataset.deleteYard);
    }
  });

  $("reports")?.addEventListener("click", event => {
    const button =
      event.target.closest("[data-restore]");

    if (button) {
      restoreContainer(button.dataset.restore);
    }
  });

  $("createUserForm")?.addEventListener(
    "submit",
    createCollaborator
  );

  $("refreshUsers")?.addEventListener(
    "click",
    loadUsers
  );

  $("usersRows")?.addEventListener("click", event => {
    const button =
      event.target.closest("[data-deactivate-user]");

    if (!button) return;

    deactivateUser(
      button.dataset.deactivateUser,
      button.dataset.userName
    );
  });

  $("refreshAudit")?.addEventListener(
    "click",
    loadAudit
  );

  $("auditContainerFilter")?.addEventListener(
    "input",
    renderAudit
  );

  $("auditOperatorFilter")?.addEventListener(
    "change",
    renderAudit
  );

  $("auditActionFilter")?.addEventListener(
    "change",
    renderAudit
  );

  document.querySelectorAll(".nav").forEach(button => {
    button.addEventListener("click", () => {

      const targetName = button.dataset.view;

      if (
        ["audit", "users"].includes(targetName) &&
        !canManageUsers()
      ) {
        alert(
          "Seu perfil não possui acesso a esta área."
        );
        return;
      }

      document.querySelectorAll(".nav").forEach(item =>
        item.classList.remove("active")
      );

      button.classList.add("active");

      document.querySelectorAll(".view").forEach(view =>
        view.classList.add("hidden")
      );

      const target = $(targetName);

      if (target) {
        target.classList.remove("hidden");

        if (target.id === "reports") {
          ensureHistoryPanel();
          renderHistory();
        }

        if (target.id === "audit") {
          loadAudit();
        }

        if (target.id === "users") {
          loadUsers();
        }
      }

      if ($("pageTitle")) {
        $("pageTitle").textContent =
          button.textContent.replace(/^[^ ]+ /, "");
      }
    });
  });

  /* Verificar configuração */

  if (!configured || !supabaseClient) {
    showLogin();

    msg(
      "loginMsg",
      "Configure a URL e a chave pública do Supabase no config.js."
    );

    return;
  }

  /* Restaurar sessão */

  try {
    const { data, error } =
      await supabaseClient.auth.getSession();

    if (error) throw error;

    if (data.session) {
      currentUser = data.session.user;

      await loadData();

    } else {
      showLogin();
    }

  } catch (error) {
    console.error(
      "Erro ao iniciar aplicação:",
      error
    );

    showLogin();

    msg(
      "loginMsg",
      "Erro ao conectar: " + error.message
    );
  }

});