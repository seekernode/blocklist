(function () {
  var el = function (id) { return document.getElementById(id); };
  var show = function (id, visible) { el(id).classList.toggle('hidden', !visible); };

  // A blocked app is shown in a window with no close button of its own, so it
  // needs its own way out whether or not a pass can be requested.
  var dismiss = el('dismiss');
  if (dismiss) {
    var closeWindow = function () {
      fetch('/intervention/dismiss', {
        method: 'POST',
        headers: { 'X-Block-List-Token': CONFIG.token }
      });
    };
    dismiss.addEventListener('click', closeWindow);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeWindow();
    });
  }

  if (CONFIG.mode === 'block' || CONFIG.unavailableReason) return;

  var remaining = CONFIG.breatheSeconds;
  var submit = el('submit');
  var reason = el('reason');
  var hint = el('hint');
  var baseHint = hint.textContent;
  var required = Math.max(1, CONFIG.minReasonLength);

  // The button needs the countdown AND a long enough reason, so the hint has to
  // say which one is still holding it back.
  var updateSubmit = function () {
    var length = reason.value.trim().length;
    var longEnough = length >= required;
    submit.disabled = remaining > 0 || !longEnough;

    if (remaining <= 0 && !longEnough) {
      var needed = required - length;
      hint.textContent = needed + ' more character' + (needed === 1 ? '' : 's') + ' needed';
    } else {
      hint.textContent = baseHint;
    }
  };

  var tick = function () {
    if (remaining <= 0) {
      show('breathe', false);
      updateSubmit();
      reason.focus();
      return;
    }
    el('breathe').textContent = 'Take a breath \u2014 ' + remaining + 's';
    remaining -= 1;
    updateSubmit();
    setTimeout(tick, 1000);
  };
  tick();

  reason.addEventListener('input', updateSubmit);

  submit.addEventListener('click', function () {
    show('form', false);
    show('thinking', true);

    fetch('/intervention/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Block-List-Token': CONFIG.token },
      body: JSON.stringify({ target: CONFIG.target, reason: reason.value })
    })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        show('thinking', false);
        var verdict = el('verdict');
        verdict.textContent = result.message || '';
        verdict.classList.add(result.decision === 'allow' ? 'allow' : 'deny');
        show('verdict', true);

        if (result.decision === 'allow') {
          // The verdict stays up until they choose to go on, so the real reason
          // for the pass — including a fallback — is always readable.
          redirectTo = result.redirectTo || null;
          show('continue', true);
          el('continue-button').focus();
        } else {
          show('retry', true);
        }
      })
      .catch(function (error) {
        show('thinking', false);
        el('verdict').textContent =
          'Block List could not be reached: ' + ((error && error.message) || String(error));
        show('verdict', true);
        show('retry', true);
      });
  });

  var redirectTo = null;
  var continueButton = el('continue-button');
  continueButton.addEventListener('click', function () {
    if (CONFIG.target.kind !== 'app') {
      window.location.replace(redirectTo || CONFIG.target.value);
      return;
    }
    continueButton.disabled = true;
    fetch('/intervention/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Block-List-Token': CONFIG.token },
      body: JSON.stringify({ target: CONFIG.target })
    })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        if (result.ok) return;
        continueButton.disabled = false;
        el('continue-error').textContent = result.message || 'Could not open it.';
        show('continue-error', true);
      })
      .catch(function (error) {
        continueButton.disabled = false;
        el('continue-error').textContent =
          'Block List could not be reached: ' + ((error && error.message) || String(error));
        show('continue-error', true);
      });
  });

  el('retry-button').addEventListener('click', function () {
    var verdict = el('verdict');
    verdict.classList.remove('allow', 'deny');
    show('verdict', false);
    show('retry', false);
    show('form', true);
    updateSubmit();
  });
})();
