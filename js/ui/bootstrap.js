'use strict';

const closeFontsIfOutside = e => {
  const p = $('#fontsPanel');
  if (!p.classList.contains('open')) return;
  if (p.contains(e.target) || e.target.closest?.('#fontSelect')) return;
  p.classList.remove('open');
  $('#fontSelect')?.setAttribute('aria-expanded', 'false');
};

document.addEventListener('pointerdown', closeFontsIfOutside, true);

document.addEventListener('wheel', closeFontsIfOutside, true);

function init() {
  installTooltipObserver();
  installStaticIcons();
  updateSwatches();
  buildPalette();
  buildExtra();
  updateLayerList();
  resizeView();
  const initialSize = getDefaultCanvasDimensions();
  initCanvas(initialSize.w, initialSize.h, '000000FF');
  centerCanvasAt100Percent();
  updateCursor();
  window.addEventListener('resize', () => {
    resizeView();
    if (isOpen('canvasSetupPanel')) {
      const widthInput = $('#confW'), heightInput = $('#confH');
      const nextDefaults = getDefaultCanvasDimensions();
      if (!canvasSetupDimensionEdited.width) widthInput.value = nextDefaults.w;
      if (!canvasSetupDimensionEdited.height) heightInput.value = nextDefaults.h;
    }
    const paletteScroll = $('#paletteRight').scrollLeft;
    buildPalette();
    $('#paletteRight').scrollLeft = paletteScroll;
    renderPaletteViewport();
    if (state.textField) applyTextFieldDOM(state.textField);
    refreshBrushCursor();
    updateInfo();
  });
  window.addEventListener('scroll', () => { refreshCanvasRect(); }, true);
  scheduleRender();
}

init();
