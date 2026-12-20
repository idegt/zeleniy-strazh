// Вкладка «Растения»: карточки, загрузка фото с камеры, диагностика по правилам 1-5, история, CRUD растений

import { NEEDS_PHOTO_MARKER } from './config.js';
import {
  addDiagnosis,
  deleteDiagnosis,
  deletePlant,
  getAllDiagnoses,
  getAllPlants,
  getDiagnosesByPlant,
  getSettings,
  savePlant
} from './db.js';
import { compressImageFile } from './image.js';
import { diagnosePlant } from './gemini.js';

const HEALTH_META = {
  healthy: { label: 'Здорово', cls: 'status-pill--ok' },
  attention: { label: 'Требует внимания', cls: 'status-pill--warn' },
  sick: { label: 'Нужно лечение', cls: 'status-pill--danger' },
  unclear: { label: 'Фото нечёткое', cls: 'status-pill--warn' }
};

export async function renderPlantsView(container, ctx) {
  const [settings, plants, allDiags] = await Promise.all([
    getSettings(),
    getAllPlants(),
    getAllDiagnoses()
  ]);

  const latestByPlant = new Map();
  const countByPlant = new Map();
  for (const d of allDiags) {
    if (!latestByPlant.has(d.plantId)) latestByPlant.set(d.plantId, d);
    countByPlant.set(d.plantId, (countByPlant.get(d.plantId) || 0) + 1);
  }

  const withGoodPhoto = plants.filter((p) => {
    const d = latestByPlant.get(p.id);
    return d && d.photoDataUrl && d.photoQuality !== 'unclear';
  }).length;
  const needPhotoCount = plants.length - withGoodPhoto;
  const placedOnPlan = plants.filter((p) => typeof p.pinX === 'number' && typeof p.pinY === 'number').length;

  const esc = ctx.escapeHtml;
  const hasKey = Boolean((settings.apiKey || '').trim() || (settings.proxyUrl || '').trim());

  let html = '';

  if (!hasKey) {
    html += `
      <div class="card card--warn">
        <div class="flex-between">
          <div>
            <strong>Подключите бесплатный Gemini API</strong>
            <div style="font-size:13px; margin-top:3px;">
              Для диагностики по фото и составления графиков вставьте бесплатный ключ из Google AI Studio (подписка не нужна).
            </div>
          </div>
          <button class="btn btn--primary btn--sm" data-action="go-settings" type="button">Настроить</button>
        </div>
      </div>
    `;
  }

  const hasFloorPlan = Boolean(
    (settings.floorPlanMode === 'gdrive' && settings.cachedFloorPlanDataUrl) ||
    (settings.floorPlanMode === 'custom' && settings.customFloorPlanDataUrl)
  );

  if (!hasFloorPlan) {
    html += `
      <div class="card">
        <div class="flex-between">
          <div>
            <strong>☁️ Загрузите план квартиры с Google Диска</strong>
            <div class="muted" style="margin-top:2px;">
              План квартиры хранится приватно на вашем Google Диске. Откройте вкладку «План и настройки» и нажмите «Загрузить план с Google Диска», чтобы ИИ видел стороны света (С/Ю) и окна.
            </div>
          </div>
          <button class="btn btn--secondary btn--sm" data-action="go-plan" type="button">Загрузить</button>
        </div>
      </div>
    `;
  } else if (placedOnPlan === 0 && plants.length > 0) {
    html += `
      <div class="card">
        <div class="flex-between">
          <div>
            <strong>🗺️ Отметьте растения на плане квартиры</strong>
            <div class="muted" style="margin-top:2px;">
              Поставьте точки растений во вкладке «План и настройки», чтобы ИИ точнее оценивал свет (С/Ю) и близость к окнам.
            </div>
          </div>
          <button class="btn btn--secondary btn--sm" data-action="go-plan" type="button">Открыть план</button>
        </div>
      </div>
    `;
  }

  html += `
    <div class="section-header">
      <div>
        <h2 class="section-title">Мои растения (${plants.length})</h2>
        <p class="section-sub">С фото: ${withGoodPhoto} • Без фото: ${needPhotoCount}</p>
      </div>
      <div class="flex-row">
        <button class="btn btn--secondary btn--sm" data-action="add-plant" type="button">+ Растение</button>
      </div>
    </div>
  `;

  if (plants.length === 0) {
    html += `
      <div class="card" style="text-align:center; padding:28px 16px;">
        <div style="font-size:36px;">🌱</div>
        <p class="muted">Список растений пока пуст. Добавьте первое растение для наблюдения.</p>
        <button class="btn btn--primary" data-action="add-plant" type="button">Добавить растение</button>
      </div>
    `;
  } else {
    html += '<div class="plant-grid">';
    plants.forEach((plant, idx) => {
      const diag = latestByPlant.get(plant.id);
      const count = countByPlant.get(plant.id) || 0;
      const hasPhoto = Boolean(diag && diag.photoDataUrl);

      let badgeHtml = `<span class="status-pill status-pill--warn">${esc(NEEDS_PHOTO_MARKER)}</span>`;
      if (diag) {
        const meta = HEALTH_META[diag.healthStatus] || HEALTH_META.attention;
        badgeHtml = `<span class="status-pill ${meta.cls}">${meta.label}</span>`;
        if (diag.photoQuality === 'unclear') {
          badgeHtml += `<span class="status-pill status-pill--warn">${esc(NEEDS_PHOTO_MARKER)}</span>`;
        }
      }

      const locBits = [];
      if (typeof plant.pinX === 'number' && typeof plant.pinY === 'number') {
        locBits.push(`📍 Метка #${idx + 1} на плане`);
      }
      if (plant.locationNote) {
        locBits.push(plant.locationNote);
      }
      const locHtml = locBits.length
        ? `<span class="status-pill status-pill--neutral">${esc(locBits.join(' • '))}</span>`
        : '';

      const summaryText = diag
        ? diag.summary || diag.photoQualityComment || 'Диагностика выполнена'
        : 'Фото ещё не загружалось — при составлении графика будет применён базовый сезонный уход.';

      const dateStr = diag
        ? `Осмотр: ${new Date(diag.createdAt).toLocaleDateString('ru-RU')} (всего: ${count})`
        : 'Осмотров пока нет';

      html += `
        <article class="plant-card" data-plant-id="${esc(plant.id)}">
          <div class="plant-card__top">
            <div class="plant-thumb">
              ${hasPhoto ? `<img src="${diag.photoDataUrl}" alt="${esc(plant.name)}" loading="lazy" />` : esc(plant.emoji || '🪴')}
            </div>
            <div class="plant-info">
              <h3 class="plant-name">${esc(plant.name)}</h3>
              ${plant.latinName ? `<div class="plant-latin">${esc(plant.latinName)}</div>` : ''}
              <div class="plant-badges">
                ${badgeHtml}
                ${locHtml}
              </div>
            </div>
          </div>
          <p class="plant-summary">${esc(summaryText)}</p>
          <div class="muted" style="font-size:12px;">${esc(dateStr)}</div>
          <div class="plant-actions">
            <button class="btn btn--primary btn--sm" data-action="diagnose" data-id="${esc(plant.id)}" type="button">
              📷 Диагностика
            </button>
            <button class="btn btn--secondary btn--sm" data-action="details" data-id="${esc(plant.id)}" type="button">
              История (${count})
            </button>
          </div>
        </article>
      `;
    });
    html += '</div>';
  }

  container.innerHTML = html;

  // Обработка кликов
  container.onclick = async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'go-settings' || action === 'go-plan') {
      ctx.navigate('settings');
      return;
    }
    if (action === 'add-plant') {
      openPlantFormModal(null, ctx);
      return;
    }
    if (action === 'diagnose') {
      const plant = plants.find((p) => p.id === id);
      if (plant) openDiagnoseModal(plant, ctx);
      return;
    }
    if (action === 'details') {
      const plant = plants.find((p) => p.id === id);
      if (plant) openPlantDetailsModal(plant, ctx);
    }
  };
}

function openDiagnoseModal(plant, ctx) {
  const esc = ctx.escapeHtml;
  const html = `
    <p class="muted mb-12">
      Сделайте чёткое фото листьев, стеблей и поверхности грунта при хорошем освещении.
      Если фото окажется размытым, «Зелёный Страж» честно предупредит об этом и не будет гадать.
    </p>
    <div class="field">
      <label for="diagPhotoInput">Фото растения «${esc(plant.name)}»</label>
      <input id="diagPhotoInput" class="input" type="file" accept="image/*" capture="environment" />
      <div class="field-hint">Можно сделать снимок камерой или выбрать из галереи — фото автоматически сожмётся до ~1280px.</div>
    </div>
    <div id="diagPreviewBox" class="hidden mb-12">
      <img id="diagPreviewImg" class="diag-photo" alt="Предпросмотр фото" />
      <div id="diagPreviewMeta" class="muted" style="font-size:12px;"></div>
    </div>
    <div class="field">
      <label for="diagUserNote">Ваш комментарий (необязательно)</label>
      <textarea id="diagUserNote" class="textarea" placeholder="Например: пожелтели нижние листья, поливал 4 дня назад, стоит у батареи…"></textarea>
    </div>
    <div class="flex-row" style="justify-content:flex-end; margin-top:14px;">
      <button id="diagCancelBtn" class="btn btn--secondary" type="button">Отмена</button>
      <button id="diagSubmitBtn" class="btn btn--primary" type="button" disabled>🔍 Запустить диагностику</button>
    </div>
  `;

  let compressed = null;

  ctx.openModal(`Диагностика: ${plant.name}`, html, (bodyEl) => {
    const fileInput = bodyEl.querySelector('#diagPhotoInput');
    const previewBox = bodyEl.querySelector('#diagPreviewBox');
    const previewImg = bodyEl.querySelector('#diagPreviewImg');
    const previewMeta = bodyEl.querySelector('#diagPreviewMeta');
    const noteInput = bodyEl.querySelector('#diagUserNote');
    const submitBtn = bodyEl.querySelector('#diagSubmitBtn');
    const cancelBtn = bodyEl.querySelector('#diagCancelBtn');

    cancelBtn.onclick = () => ctx.closeModal();

    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        ctx.setBusy(true, 'Подготавливаем фото…', 'Сжимаем изображение для быстрой отправки в Gemini');
        compressed = await compressImageFile(file, 1280, 0.82);
        previewImg.src = compressed.dataUrl;
        previewMeta.textContent = `Готово: ${compressed.width}×${compressed.height}px, ~${compressed.sizeKB} КБ`;
        previewBox.classList.remove('hidden');
        submitBtn.disabled = false;
      } catch (err) {
        ctx.toast(err.message, 'error');
      } finally {
        ctx.setBusy(false);
      }
    };

    submitBtn.onclick = async () => {
      if (!compressed) return;
      try {
        ctx.setBusy(
          true,
          `Анализируем «${plant.name}»…`,
          'Сверяем фото с планом квартиры (С/Ю, окна), сезонностью и историей'
        );
        const [settings, plants, previousDiagnoses] = await Promise.all([
          getSettings(),
          getAllPlants(),
          getDiagnosesByPlant(plant.id)
        ]);

        const result = await diagnosePlant({
          settings,
          plants,
          plant,
          photoDataUrl: compressed.dataUrl,
          previousDiagnoses,
          userNote: noteInput.value.trim()
        });

        await addDiagnosis(result);
        ctx.setBusy(false);
        ctx.closeModal();
        await ctx.refresh();

        if (result.photoQuality === 'unclear') {
          ctx.toast('Фото оказалось нечётким — посмотрите рекомендации по пересъёмке.', 'error');
        } else {
          ctx.toast(`Диагностика «${plant.name}» сохранена!`, 'ok');
        }
        openPlantDetailsModal(plant, ctx);
      } catch (err) {
        ctx.setBusy(false);
        ctx.toast(err.message, 'error');
      }
    };
  });
}

async function openPlantDetailsModal(plant, ctx) {
  const esc = ctx.escapeHtml;
  const history = await getDiagnosesByPlant(plant.id);

  let historyHtml = '';
  if (history.length === 0) {
    historyHtml = `
      <div class="card card--warn mb-12">
        <strong>Статус: ${esc(NEEDS_PHOTO_MARKER)}</strong>
        <p style="margin:6px 0 0; font-size:13px;">
          Для этого растения ещё не загружались фото. Сделайте снимок для точной диагностики, либо при составлении графика будут применены базовые правила ухода.
        </p>
      </div>
    `;
  } else {
    historyHtml = history.map((d) => {
      const meta = HEALTH_META[d.healthStatus] || HEALTH_META.attention;
      const dateStr = new Date(d.createdAt).toLocaleString('ru-RU', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
      });

      return `
        <div class="diag-card" data-diag-id="${esc(d.id)}">
          <div class="flex-between mb-8">
            <span class="status-pill ${meta.cls}">${meta.label}</span>
            <span class="muted" style="font-size:12px;">${esc(dateStr)}</span>
          </div>
          ${d.photoDataUrl ? `<img src="${d.photoDataUrl}" class="diag-photo" alt="${esc(plant.name)}" />` : ''}
          ${d.photoQuality === 'unclear' ? `
            <div class="card card--warn mb-8" style="padding:9px 11px; font-size:13px;">
              <strong>⚠️ Фото плохо читается:</strong> ${esc(d.photoQualityComment || 'Пожалуйста, переснимите растение ближе и при лучшем свете.')}
            </div>
          ` : ''}
          ${d.summary ? `<div class="detail-block"><strong>Заключение</strong>${esc(d.summary)}</div>` : ''}
          ${d.lightingAssessment ? `<div class="detail-block"><strong>☀️ Освещение (С/Ю и окна)</strong>${esc(d.lightingAssessment)}</div>` : ''}
          ${d.seasonalityNote ? `<div class="detail-block"><strong>🗓️ Сезонность</strong>${esc(d.seasonalityNote)}</div>` : ''}
          ${d.dynamicsNote ? `<div class="detail-block"><strong>📈 Динамика</strong>${esc(d.dynamicsNote)}</div>` : ''}
          ${(d.diseasesOrIssues && d.diseasesOrIssues.length) ? `
            <div class="detail-block">
              <strong>⚠️ Выявленные проблемы</strong>
              <ul class="diag-list">${d.diseasesOrIssues.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            </div>
          ` : ''}
          ${(d.recommendations && d.recommendations.length) ? `
            <div class="detail-block">
              <strong>✅ Рекомендации по уходу</strong>
              <ul class="diag-list">${d.recommendations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            </div>
          ` : ''}
          <div class="flex-between mt-8">
            <span class="muted" style="font-size:11px;">Модель: ${esc(d.modelUsed || 'Gemini')}</span>
            <button class="btn btn--secondary btn--sm" data-del-diag="${esc(d.id)}" type="button">Удалить запись</button>
          </div>
        </div>
      `;
    }).join('');
  }

  const html = `
    <div class="flex-between mb-12">
      <div>
        <div class="muted">${esc(plant.latinName || 'Домашнее растение')}</div>
        ${plant.locationNote ? `<div style="font-size:13px; margin-top:2px;">📍 ${esc(plant.locationNote)}</div>` : ''}
      </div>
      <div class="flex-row">
        <button id="detailPhotoBtn" class="btn btn--primary btn--sm" type="button">📷 Новое фото</button>
        <button id="detailEditBtn" class="btn btn--secondary btn--sm" type="button">✏️</button>
      </div>
    </div>
    ${historyHtml}
    <div class="divider"></div>
    <div class="flex-between">
      <button id="detailDeletePlantBtn" class="btn btn--danger btn--sm" type="button">Удалить растение</button>
      <button id="detailCloseBtn" class="btn btn--secondary btn--sm" type="button">Закрыть</button>
    </div>
  `;

  ctx.openModal(`${plant.emoji || '🪴'} ${plant.name}`, html, (bodyEl) => {
    bodyEl.querySelector('#detailPhotoBtn').onclick = () => openDiagnoseModal(plant, ctx);
    bodyEl.querySelector('#detailEditBtn').onclick = () => openPlantFormModal(plant, ctx);
    bodyEl.querySelector('#detailCloseBtn').onclick = () => ctx.closeModal();

    bodyEl.querySelector('#detailDeletePlantBtn').onclick = async () => {
      if (!confirm(`Удалить «${plant.name}» и всю его историю фото?`)) return;
      await deletePlant(plant.id);
      ctx.closeModal();
      ctx.toast(`Растение «${plant.name}» удалено.`);
      await ctx.refresh();
    };

    bodyEl.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('button[data-del-diag]');
      if (!delBtn) return;
      if (!confirm('Удалить эту запись осмотра из истории?')) return;
      await deleteDiagnosis(delBtn.dataset.delDiag);
      ctx.toast('Запись удалена.');
      await ctx.refresh();
      openPlantDetailsModal(plant, ctx);
    });
  });
}

function openPlantFormModal(plant, ctx) {
  const esc = ctx.escapeHtml;
  const isEdit = Boolean(plant);

  const html = `
    <div class="field">
      <label for="plantNameInput">Название растения *</label>
      <input id="plantNameInput" class="input" type="text" value="${esc(plant?.name || '')}" placeholder="Например: Монстера или Фикус" />
    </div>
    <div class="row-2">
      <div class="field">
        <label for="plantLatinInput">Ботаническое название</label>
        <input id="plantLatinInput" class="input" type="text" value="${esc(plant?.latinName || '')}" placeholder="Необязательно" />
      </div>
      <div class="field">
        <label for="plantEmojiInput">Иконка</label>
        <input id="plantEmojiInput" class="input" type="text" value="${esc(plant?.emoji || '🪴')}" maxlength="4" />
      </div>
    </div>
    <div class="field">
      <label for="plantLocInput">Описание места в квартире</label>
      <input id="plantLocInput" class="input" type="text" value="${esc(plant?.locationNote || '')}" placeholder="Например: Подоконник в комнате 5 (северо-запад)" />
      <div class="field-hint">Точку на самом плане квартиры можно поставить во вкладке «План и настройки».</div>
    </div>
    <div class="flex-row" style="justify-content:flex-end; margin-top:14px;">
      <button id="plantFormCancel" class="btn btn--secondary" type="button">Отмена</button>
      <button id="plantFormSave" class="btn btn--primary" type="button">Сохранить</button>
    </div>
  `;

  ctx.openModal(isEdit ? `Редактировать: ${plant.name}` : 'Новое растение', html, (bodyEl) => {
    bodyEl.querySelector('#plantFormCancel').onclick = () => ctx.closeModal();
    bodyEl.querySelector('#plantFormSave').onclick = async () => {
      const name = bodyEl.querySelector('#plantNameInput').value.trim();
      if (!name) {
        ctx.toast('Введите название растения.', 'error');
        return;
      }
      await savePlant({
        ...(plant || {}),
        name,
        latinName: bodyEl.querySelector('#plantLatinInput').value.trim(),
        emoji: bodyEl.querySelector('#plantEmojiInput').value.trim() || '🪴',
        locationNote: bodyEl.querySelector('#plantLocInput').value.trim()
      });
      ctx.closeModal();
      ctx.toast(isEdit ? 'Изменения сохранены.' : `Растение «${name}» добавлено!`, 'ok');
      await ctx.refresh();
    };
  });
}
