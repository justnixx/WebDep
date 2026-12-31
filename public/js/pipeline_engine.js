/**
 * WebDep Organic Fluid Water Pipeline Engine
 * Hardware-accelerated fluid pipeline visualization with smooth state transitions,
 * dynamic vial fill levels, liquid physics, and stage indicators
 */

import { PIPELINE_STAGES } from './state.js';

const waterPipelines = {};

function initWaterPipelineDOM(container, containerId, stages = PIPELINE_STAGES) {
  const isCompact = container.classList.contains('card-pipeline-track') ||
    containerId.startsWith('db-pipeline-track') ||
    containerId.startsWith('service-pipeline-track') ||
    container.closest('.card') !== null;
  const wrapperClass = isCompact ? 'water-pipeline-wrapper compact' : 'water-pipeline-wrapper';
  container.innerHTML = `
    <div class="${wrapperClass}" id="water-wrapper-${containerId}">
      ${stages.map((s, idx) => `
        <div class="water-stage-unit" data-unit-idx="${idx}">
          <div class="water-node-vial" data-vial-idx="${idx}">
            <div class="water-vial-bg"></div>
            <div class="water-vial-liquid">
              <div class="water-wave-surface"></div>
            </div>
            <div class="water-vial-content">
              <span class="water-vial-num">${idx + 1}</span>
              <svg class="water-vial-icon water-vial-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
              <svg class="water-vial-icon water-vial-cross" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </div>
          </div>
          <div class="water-node-info">
            <div class="water-node-name">${s.label}</div>
            <div class="water-node-sub">Queued</div>
          </div>
          ${idx < stages.length - 1 ? `
            <div class="water-pipe-segment" data-pipe-idx="${idx}">
              <div class="water-pipe-glass">
                <div class="water-pipe-liquid">
                  <div class="water-pipe-meniscus"></div>
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      `).join('')}
    </div>
  `;
}

function getOrCacheStageNodes(pipeline, container) {
  if (pipeline.stageNodes && pipeline.stageNodes.length === (pipeline.stages || PIPELINE_STAGES).length) {
    if (pipeline.stageNodes[0]?.unit && pipeline.stageNodes[0].unit.isConnected) {
      return pipeline.stageNodes;
    }
  }
  const stages = pipeline.stages || PIPELINE_STAGES;
  pipeline.stageNodes = stages.map((s, idx) => {
    const unit = container.querySelector(`.water-stage-unit[data-unit-idx="${idx}"]`);
    if (!unit) return null;
    return {
      unit,
      vial: unit.querySelector('.water-node-vial'),
      liquid: unit.querySelector('.water-vial-liquid'),
      num: unit.querySelector('.water-vial-num'),
      check: unit.querySelector('.water-vial-check'),
      cross: unit.querySelector('.water-vial-cross'),
      name: unit.querySelector('.water-node-name'),
      sub: unit.querySelector('.water-node-sub'),
      pipeLiquid: unit.querySelector('.water-pipe-liquid'),
      meniscus: unit.querySelector('.water-pipe-meniscus'),
      _lastVialClass: '',
      _lastSubText: '',
      _lastSubClass: '',
      _lastNameClass: '',
      _lastPipeClass: '',
      _lastNumDisplay: '',
      _lastCheckDisplay: '',
      _lastCrossDisplay: '',
      _lastHeight: -1,
      _lastWidth: -1,
    };
  });
  return pipeline.stageNodes;
}

function updateWaterDOM(pipeline) {
  const container = document.getElementById(pipeline.containerId);
  if (!container) return;

  const stageNodes = getOrCacheStageNodes(pipeline, container);
  const stages = pipeline.stages || PIPELINE_STAGES;
  const maxP = stages.length;
  const P = pipeline.currentProgress;
  const isFailed = pipeline.status === 'failed';
  const isSuccess = pipeline.status === 'success';
  const activeIdx = pipeline.activeStageIdx ?? -1;
  const failedIdx = isFailed ? pipeline.failedStageIdx : -1;
  const isDraining = (pipeline.targetProgress < pipeline.currentProgress) || (pipeline.status === 'idle' && P > 0);
  const drainStageIdx = isDraining ? Math.min(stages.length - 1, Math.max(0, Math.floor(P))) : -1;

  stages.forEach((s, idx) => {
    const nodes = stageNodes ? stageNodes[idx] : null;
    if (!nodes) return;

    const { vial, liquid, num, check, cross, name, sub, pipeLiquid, meniscus } = nodes;
    let vialHeight = 0;

    const setDisplay = (el, val, prop) => {
      if (el && nodes[prop] !== val) {
        el.style.display = val;
        nodes[prop] = val;
      }
    };
    const setClass = (el, val, prop) => {
      if (el && nodes[prop] !== val) {
        el.className = val;
        nodes[prop] = val;
      }
    };
    const setText = (el, val, prop) => {
      if (el && nodes[prop] !== val) {
        el.textContent = val;
        nodes[prop] = val;
      }
    };

    // Draining
    if (isDraining) {
      if (idx > drainStageIdx) {
        vialHeight = 0;
        setClass(vial, 'water-node-vial queued', '_lastVialClass');
        setDisplay(num, 'block', '_lastNumDisplay');
        setDisplay(check, 'none', '_lastCheckDisplay');
        setDisplay(cross, 'none', '_lastCrossDisplay');
        setText(sub, pipeline.status === 'idle' ? 'Idle' : 'Queued', '_lastSubText');
        setClass(sub, 'water-node-sub queued', '_lastSubClass');
        setClass(name, 'water-node-name queued', '_lastNameClass');
        if (pipeLiquid) {
          if (nodes._lastPipeFrac !== 0) {
            pipeLiquid.style.transform = 'scaleX(0)';
            nodes._lastPipeFrac = 0;
          }
          setClass(pipeLiquid, 'water-pipe-liquid empty', '_lastPipeClass');
          if (meniscus) meniscus.style.opacity = '0';
        }
      } else if (idx < drainStageIdx) {
        vialHeight = 100;
        setClass(vial, 'water-node-vial completed', '_lastVialClass');
        setDisplay(num, 'none', '_lastNumDisplay');
        setDisplay(check, 'block', '_lastCheckDisplay');
        setDisplay(cross, 'none', '_lastCrossDisplay');
        setText(sub, 'Done', '_lastSubText');
        setClass(sub, 'water-node-sub completed', '_lastSubClass');
        setClass(name, 'water-node-name completed', '_lastNameClass');
        if (pipeLiquid) {
          if (nodes._lastPipeFrac !== 1) {
            pipeLiquid.style.transform = 'scaleX(1)';
            nodes._lastPipeFrac = 1;
          }
          setClass(pipeLiquid, 'water-pipe-liquid filled', '_lastPipeClass');
          if (meniscus) meniscus.style.opacity = '0';
        }
      } else {
        const fraction = Math.max(0, Math.min(1.0, P - idx));
        if (idx < stages.length - 1) {
          if (fraction >= 0.6) {
            const pipeFrac = (fraction - 0.6) / 0.4;
            const pipeWidth = Math.min(100, Math.max(0, pipeFrac * 100));
            if (pipeLiquid) {
              const roundedPFrac = Math.round((pipeWidth / 100) * 1000) / 1000;
              if (nodes._lastPipeFrac !== roundedPFrac) {
                pipeLiquid.style.transform = `scaleX(${roundedPFrac})`;
                nodes._lastPipeFrac = roundedPFrac;
              }
              setClass(pipeLiquid, 'water-pipe-liquid draining', '_lastPipeClass');
              if (meniscus) meniscus.style.opacity = '0';
            }
            vialHeight = 100;
            setClass(vial, 'water-node-vial active', '_lastVialClass');
            setDisplay(num, 'block', '_lastNumDisplay');
            setDisplay(check, 'none', '_lastCheckDisplay');
            setDisplay(cross, 'none', '_lastCrossDisplay');
            setText(sub, 'Emptying', '_lastSubText');
            setClass(sub, 'water-node-sub draining active', '_lastSubClass');
            setClass(name, 'water-node-name active', '_lastNameClass');
          } else {
            if (pipeLiquid) {
              if (nodes._lastPipeFrac !== 0) {
                pipeLiquid.style.transform = 'scaleX(0)';
                nodes._lastPipeFrac = 0;
              }
              setClass(pipeLiquid, 'water-pipe-liquid empty', '_lastPipeClass');
              if (meniscus) meniscus.style.opacity = '0';
            }
            vialHeight = Math.min(100, Math.max(0, (fraction / 0.6) * 100));
            setClass(vial, 'water-node-vial draining', '_lastVialClass');
            setDisplay(num, 'block', '_lastNumDisplay');
            setDisplay(check, 'none', '_lastCheckDisplay');
            setDisplay(cross, 'none', '_lastCrossDisplay');
            setText(sub, 'Emptying', '_lastSubText');
            setClass(sub, 'water-node-sub draining', '_lastSubClass');
            setClass(name, 'water-node-name active', '_lastNameClass');
          }
        } else {
          vialHeight = Math.min(100, Math.max(0, (fraction / 0.8) * 100));
          setClass(vial, 'water-node-vial draining', '_lastVialClass');
          setDisplay(num, 'block', '_lastNumDisplay');
          setDisplay(check, 'none', '_lastCheckDisplay');
          setDisplay(cross, 'none', '_lastCrossDisplay');
          setText(sub, 'Emptying', '_lastSubText');
          setClass(sub, 'water-node-sub draining', '_lastSubClass');
          setClass(name, 'water-node-name active', '_lastNameClass');
        }
      }
    }
    // Forward filling
    else {
      if (P >= idx + 0.6) {
        vialHeight = 100;
      } else if (P > idx) {
        vialHeight = Math.min(100, Math.max(0, ((P - idx) / 0.6) * 100));
      }

      if (isFailed && idx === failedIdx && P >= idx + 0.5) {
        setClass(vial, 'water-node-vial failed', '_lastVialClass');
        setDisplay(num, 'none', '_lastNumDisplay');
        setDisplay(check, 'none', '_lastCheckDisplay');
        setDisplay(cross, 'block', '_lastCrossDisplay');
        setText(sub, pipeline.cancelled ? 'Cancelled' : 'Failed', '_lastSubText');
        setClass(sub, 'water-node-sub failed', '_lastSubClass');
        setClass(name, 'water-node-name failed', '_lastNameClass');
      } else if ((idx < activeIdx && P >= idx + 0.6) || (isSuccess && P >= idx + 0.6)) {
        setClass(vial, 'water-node-vial completed', '_lastVialClass');
        setDisplay(num, 'none', '_lastNumDisplay');
        setDisplay(check, 'block', '_lastCheckDisplay');
        setDisplay(cross, 'none', '_lastCrossDisplay');
        setText(sub, 'Done', '_lastSubText');
        setClass(sub, 'water-node-sub completed', '_lastSubClass');
        setClass(name, 'water-node-name completed', '_lastNameClass');
      } else if (P > idx) {
        setClass(vial, 'water-node-vial active', '_lastVialClass');
        setDisplay(num, 'block', '_lastNumDisplay');
        setDisplay(check, 'none', '_lastCheckDisplay');
        setDisplay(cross, 'none', '_lastCrossDisplay');
        setText(sub, 'In progress', '_lastSubText');
        setClass(sub, 'water-node-sub active', '_lastSubClass');
        setClass(name, 'water-node-name active', '_lastNameClass');
      } else {
        setClass(vial, 'water-node-vial queued', '_lastVialClass');
        setDisplay(num, 'block', '_lastNumDisplay');
        setDisplay(check, 'none', '_lastCheckDisplay');
        setDisplay(cross, 'none', '_lastCrossDisplay');
        setText(sub, pipeline.status === 'idle' ? 'Idle' : 'Queued', '_lastSubText');
        setClass(sub, 'water-node-sub queued', '_lastSubClass');
        setClass(name, 'water-node-name queued', '_lastNameClass');
      }

      if (idx < stages.length - 1 && pipeLiquid) {
        let pipeWidth = 0;
        if (P >= idx + 1.0) {
          pipeWidth = 100;
          setClass(pipeLiquid, 'water-pipe-liquid filled', '_lastPipeClass');
          if (meniscus) meniscus.style.opacity = '0';
        } else if (P > idx + 0.6) {
          pipeWidth = Math.min(100, Math.max(0, ((P - (idx + 0.6)) / 0.4) * 100));
          setClass(pipeLiquid, 'water-pipe-liquid flowing', '_lastPipeClass');
          if (meniscus) meniscus.style.opacity = '1';
        } else {
          pipeWidth = 0;
          setClass(pipeLiquid, 'water-pipe-liquid empty', '_lastPipeClass');
          if (meniscus) meniscus.style.opacity = '0';
        }
        const roundedPFrac = Math.round((pipeWidth / 100) * 1000) / 1000;
        if (nodes._lastPipeFrac !== roundedPFrac) {
          pipeLiquid.style.transform = `scaleX(${roundedPFrac})`;
          nodes._lastPipeFrac = roundedPFrac;
        }
      }
    }

    if (liquid) {
      const roundedVFrac = Math.round((vialHeight / 100) * 1000) / 1000;
      if (nodes._lastVialFrac !== roundedVFrac) {
        liquid.style.transform = `scaleY(${roundedVFrac})`;
        nodes._lastVialFrac = roundedVFrac;
      }
    }
  });

  if (isSuccess && P >= maxP - 0.05) {
    if (pipeline.containerId === 'main-pipeline-track' || pipeline.containerId === 'overview-pipeline-track') {
      const badge = document.getElementById('pipeline-status-badge');
      if (badge && !badge.textContent.toLowerCase().includes('deployed')) {
        badge.textContent = 'Deployed (live)';
        badge.className = 'badge badge-success';
      }
      const overviewBadge = document.getElementById('active-dep-kind');
      if (overviewBadge && !overviewBadge.textContent.toLowerCase().includes('live')) {
        overviewBadge.textContent = 'Deployed';
        overviewBadge.className = 'badge badge-success';
      }
      if (typeof window.renderWebsiteWorkspaceHeader === 'function') {
        window.renderWebsiteWorkspaceHeader();
      }
    }
    const svcMatch = pipeline.containerId.match(/^service-pipeline-track-(\d+)$/);
    if (svcMatch) {
      const sBadge = document.getElementById(`service-pipeline-badge-${svcMatch[1]}`);
      if (sBadge) {
        // Redundant status removed when online; main card header already shows Online
        sBadge.style.display = 'none';
      }
    }
  } else if (isDraining && P > 0.1) {
    if (pipeline.containerId === 'main-pipeline-track' || pipeline.containerId === 'overview-pipeline-track') {
      const badge = document.getElementById('pipeline-status-badge');
      if (badge && !badge.textContent.toLowerCase().includes('stopping')) {
        badge.textContent = 'Stopping';
        badge.className = 'badge badge-warning';
      }
    }
    const svcMatch = pipeline.containerId.match(/^service-pipeline-track-(\d+)$/);
    if (svcMatch) {
      const sBadge = document.getElementById(`service-pipeline-badge-${svcMatch[1]}`);
      if (sBadge && !sBadge.textContent.toLowerCase().includes('stopping')) {
        sBadge.textContent = 'Stopping';
        sBadge.className = 'badge badge-warning';
      }
    }
  } else if (pipeline.status === 'idle' && P <= 0.05) {
    if (pipeline.containerId === 'main-pipeline-track' || pipeline.containerId === 'overview-pipeline-track') {
      const badge = document.getElementById('pipeline-status-badge');
      if (badge && badge.textContent !== 'Idle') {
        badge.textContent = 'Idle';
        badge.className = 'badge badge-neutral';
      }
    }
    const svcMatch = pipeline.containerId.match(/^service-pipeline-track-(\d+)$/);
    if (svcMatch) {
      const sBadge = document.getElementById(`service-pipeline-badge-${svcMatch[1]}`);
      if (sBadge && sBadge.textContent !== 'Stopped' && sBadge.textContent !== 'Idle') {
        sBadge.textContent = 'Stopped';
        sBadge.className = 'badge badge-danger';
      }
    }
  }
}

/** How fast the pipeline fills, in stages per second. */
const FILL_SPEED = 0.55;
/** Far behind (several stages finished at once), it speeds up to be there in about this long. */
const CATCH_UP_SECONDS = 0.8;

function fillSpeed(distance) {
  return Math.max(FILL_SPEED, Math.abs(distance) / CATCH_UP_SECONDS);
}

/**
 * How far each deployment (or app without one) had filled when last drawn. The tracks are shared:
 * the same one shows whichever app is open, so its own position says nothing about this app.
 */
const fillMemory = new Map();
const FILL_MEMORY_MAX = 100;

function rememberFill(pipeline) {
  if (!pipeline.key) return;
  fillMemory.delete(pipeline.key);
  fillMemory.set(pipeline.key, { progress: pipeline.currentProgress, at: Date.now() });
  if (fillMemory.size > FILL_MEMORY_MAX) fillMemory.delete(fillMemory.keys().next().value);
}

/** Moves `from` toward `to` by the time that passed, as if the animation had kept playing. */
export function advanceFill(from, to, elapsedMs) {
  const step = (Math.max(0, elapsedMs) / 1000) * fillSpeed(to - from);
  return from <= to ? Math.min(to, from + step) : Math.max(to, from - step);
}

/**
 * Where a track starts when it begins showing something else: where that had got to, plus the time
 * since. Seen for the first time, finished stages are shown finished and only the current one fills.
 */
export function initialFill({ status, activeIdx, target, remembered, now }) {
  if (status === 'idle') return 0;
  const running = status !== 'success' && status !== 'failed';
  const fallback = running ? Math.max(0, activeIdx) : target;
  if (!remembered || remembered.progress > target) return fallback;
  return Math.max(running ? fallback : 0, advanceFill(remembered.progress, target, now - remembered.at));
}

function startWaterLoop(pipeline) {
  if (pipeline.isLooping) return;
  pipeline.isLooping = true;

  let lastTime = performance.now();

  function step(now) {
    const container = document.getElementById(pipeline.containerId);
    // Also stop when the track was handed to another pipeline: two loops would fight over it.
    if (!container || waterPipelines[pipeline.containerId] !== pipeline) {
      pipeline.isLooping = false;
      return;
    }

    const elapsedMs = now - lastTime;
    lastTime = now;
    if (elapsedMs > 500) {
      // The browser pauses drawing while its tab is in the background: catch up.
      pipeline.currentProgress = advanceFill(pipeline.currentProgress, pipeline.targetProgress, elapsedMs);
    }
    const dt = Math.min(Math.max(elapsedMs / 1000, 0.001), 0.05);
    const diff = pipeline.targetProgress - pipeline.currentProgress;

    const maxSpeed = fillSpeed(diff) * dt;
    const factor = 1 - Math.exp(-dt * 4.2);
    const speed = Math.max(0.12 * dt, Math.min(maxSpeed, Math.abs(diff) * factor));

    if (Math.abs(diff) > 0.0008) {
      if (diff > 0) {
        pipeline.currentProgress = Math.min(pipeline.targetProgress, pipeline.currentProgress + speed);
      } else {
        pipeline.currentProgress = Math.max(pipeline.targetProgress, pipeline.currentProgress - speed);
      }
      rememberFill(pipeline);
      updateWaterDOM(pipeline);
      requestAnimationFrame(step);
    } else {
      pipeline.currentProgress = pipeline.targetProgress;
      rememberFill(pipeline);
      updateWaterDOM(pipeline);
      pipeline.isLooping = false;
    }
  }

  requestAnimationFrame(step);
}

/**
 * Draws a pipeline. `depId` is the deployment it shows, `owner` the app or database it belongs to
 * ("project:3"); together they tell when a shared track switches to something else.
 */
function renderPipelineStages(containerId, currentStage, shownStatus, depId = null, stages = PIPELINE_STAGES, owner = null) {
  // A cancelled deployment stops where it was, like a failed one, under its own name.
  const cancelled = shownStatus === 'cancelled';
  const currentStatus = cancelled ? 'failed' : shownStatus;
  const container = document.getElementById(containerId);
  if (!container) return;

  let pipeline = waterPipelines[containerId];
  if (!pipeline || !container.querySelector('.water-pipeline-wrapper') || pipeline.stages !== stages) {
    initWaterPipelineDOM(container, containerId, stages);
    pipeline = {
      containerId,
      stages,
      currentProgress: 0,
      targetProgress: 0,
      status: currentStatus,
      activeStageIdx: -1,
      failedStageIdx: -1,
      lastDeploymentId: null,
      key: null,
      owner: null,
      awaitingDeployment: false,
      isLooping: false,
      stageNodes: null,
    };
    waterPipelines[containerId] = pipeline;
  }

  const currentIndex = Math.max(0, stages.findIndex((s) => s.id === currentStage));
  pipeline.status = currentStatus;
  pipeline.cancelled = cancelled;
  pipeline.failedStageIdx = -1;
  if (currentStatus === 'idle') {
    pipeline.activeStageIdx = -1;
    pipeline.targetProgress = 0;
  } else if (currentStatus === 'failed') {
    pipeline.failedStageIdx = currentIndex;
    pipeline.activeStageIdx = currentIndex;
    pipeline.targetProgress = currentIndex + 0.6;
  } else if (currentStatus === 'success') {
    pipeline.activeStageIdx = stages.length - 1;
    pipeline.targetProgress = stages.length;
  } else {
    pipeline.activeStageIdx = currentIndex;
    pipeline.targetProgress = currentIndex + 0.6;
  }

  const key = depId ? `dep:${depId}` : (owner || containerId);
  if (pipeline.key !== key) {
    // The Deploy button already started this deployment's animation: carry on from there.
    const justStarted = pipeline.awaitingDeployment && Boolean(depId) && pipeline.owner === owner
      && currentStatus !== 'success' && currentStatus !== 'failed';
    if (!justStarted) {
      pipeline.currentProgress = initialFill({
        status: currentStatus,
        activeIdx: pipeline.activeStageIdx,
        target: pipeline.targetProgress,
        remembered: fillMemory.get(key),
        now: Date.now(),
      });
    }
    pipeline.key = key;
  }
  pipeline.awaitingDeployment = false;
  pipeline.owner = owner;
  if (depId) pipeline.lastDeploymentId = depId;

  if (currentStatus === 'idle' && !pipeline.isLooping) pipeline.currentProgress = 0;
  updateWaterDOM(pipeline);
  if (owner) lastDrawn.set(owner, [currentStage, shownStatus, depId, stages]);
  if (Math.abs(pipeline.targetProgress - pipeline.currentProgress) > 0.0008) {
    startWaterLoop(pipeline);
  } else {
    rememberFill(pipeline);
  }
}

/** What each app's pipeline showed last. */
const lastDrawn = new Map();

/**
 * Shows an app's own last pipeline while its page loads, so a shared track never flashes the app
 * that was open before.
 */
function recallPipeline(containerId, owner, stages = PIPELINE_STAGES) {
  if (!owner || waterPipelines[containerId]?.owner === owner) return;
  const [stage, status, depId, drawnStages] = lastDrawn.get(owner) || ['idle', 'idle', null, stages];
  renderPipelineStages(containerId, stage, status, depId, drawnStages, owner);
}

/** Empties a track the moment Deploy is clicked, before the new deployment has a number. */
function resetWaterPipeline(containerId, owner = null) {
  const p = waterPipelines[containerId];
  if (p) {
    p.currentProgress = 0.0;
    p.targetProgress = 0.6;
    p.status = 'running';
    p.activeStageIdx = 0;
    p.failedStageIdx = -1;
    p.lastDeploymentId = null;
    p.key = null;
    p.owner = owner;
    p.awaitingDeployment = true;
    updateWaterDOM(p);
    startWaterLoop(p);
  }
}

// Window bindings
window.waterPipelines = waterPipelines;
window.renderPipelineStages = renderPipelineStages;
window.resetWaterPipeline = resetWaterPipeline;

export {
  waterPipelines,
  renderPipelineStages,
  resetWaterPipeline,
  recallPipeline,
};

