System.register([], function (_export, _context) {
  "use strict";

  var cc, Application;
  function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }
  function _classCallCheck(instance, Constructor) { if (!(instance instanceof Constructor)) { throw new TypeError("Cannot call a class as a function"); } }
  function _defineProperties(target, props) { for (var i = 0; i < props.length; i++) { var descriptor = props[i]; descriptor.enumerable = descriptor.enumerable || false; descriptor.configurable = true; if ("value" in descriptor) descriptor.writable = true; Object.defineProperty(target, _toPropertyKey(descriptor.key), descriptor); } }
  function _createClass(Constructor, protoProps, staticProps) { if (protoProps) _defineProperties(Constructor.prototype, protoProps); if (staticProps) _defineProperties(Constructor, staticProps); Object.defineProperty(Constructor, "prototype", { writable: false }); return Constructor; }
  function _toPropertyKey(arg) { var key = _toPrimitive(arg, "string"); return typeof key === "symbol" ? key : String(key); }
  function _toPrimitive(input, hint) { if (_typeof(input) !== "object" || input === null) return input; var prim = input[Symbol.toPrimitive]; if (prim !== undefined) { var res = prim.call(input, hint || "default"); if (_typeof(res) !== "object") return res; throw new TypeError("@@toPrimitive must return a primitive value."); } return (hint === "string" ? String : Number)(input); }
  return {
    setters: [],
    execute: function () {
      _export("Application", Application = /*#__PURE__*/function () {
        function Application() {
          _classCallCheck(this, Application);
          this.settingsPath = 'src/settings.json';
          this.showFPS = false;
        }
        _createClass(Application, [{
          key: "init",
          value: function init(engine) {
            cc = engine;
            cc.game.onPostBaseInitDelegate.add(this.onPostInitBase.bind(this));
            cc.game.onPostSubsystemInitDelegate.add(this.onPostSystemInit.bind(this));
          }
        }, {
          key: "onPostInitBase",
          value: function onPostInitBase() {
            if (window.__OG_BLOCKBLAST_SKIN && cc && cc.macro) { cc.macro.ENABLE_TRANSPARENT_CANVAS = true; }
            // cc.settings.overrideSettings('assets', 'server', '');
            // do custom logic
          }
        }, {
          key: "onPostSystemInit",
          value: function onPostSystemInit() {
            // do custom logic
          }
        }, {
          key: "start",
          value: function start() {
            return cc.game.init({
              debugMode: false ? cc.DebugMode.INFO : cc.DebugMode.ERROR,
              settingsPath: this.settingsPath,
              overrideSettings: {
                // assets: {
                //      preloadBundles: [{ bundle: 'main', version: 'xxx' }],
                // }
                profiling: {
                  showFPS: this.showFPS
                }
              }
            }).then(function () {
              if (window.__OG_BLOCKBLAST_SKIN && cc && cc.director) {
              var __sk = window.__OG_BLOCKBLAST_SKIN;
              cc.director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH, function () {
                try {
                  var scene = cc.director.getScene();
                  if (!scene) return;
                  var cams = scene.getComponentsInChildren(cc.Camera);
                  for (var ci = 0; ci < cams.length; ci++) {
                    cams[ci].clearColor = new cc.Color(0, 0, 0, 0);
                  }
                  var canvas = scene.getChildByName('Canvas');
                  var world = canvas && canvas.getChildByName('World');
                  var bgNode = world && world.getChildByName('bg');
                  if (bgNode) { bgNode.active = false; }
                  var ui = canvas && canvas.getChildByName('Ui');
                  if (ui) {
                    var scoreVal = ui.getChildByName('Score') && ui.getChildByName('Score').getChildByName('val');
                    if (scoreVal && scoreVal.getComponent(cc.Label)) {
                      scoreVal.getComponent(cc.Label).color = new cc.Color(__sk.score[0], __sk.score[1], __sk.score[2], 255);
                    }
                    var bestVal = ui.getChildByName('ScoreBest') && ui.getChildByName('ScoreBest').getChildByName('val');
                    if (bestVal && bestVal.getComponent(cc.Label)) {
                      bestVal.getComponent(cc.Label).color = new cc.Color(__sk.best[0], __sk.best[1], __sk.best[2], 255);
                    }
                  }
                  window.parent && window.parent.postMessage({ type: 'og-state', event: 'ready', mode: 'play' }, '*');
                  if (__sk.cellRgb) {
                    var tintCells = function () {
                      try {
                        var mapNode = world && world.getChildByName('Map');
                        if (!mapNode) return;
                        var sprites = mapNode.getComponentsInChildren(cc.Sprite);
                        for (var si = 0; si < sprites.length; si++) {
                          var sp = sprites[si];
                          var c = sp.color;
                          if (c && c.r < 65 && c.g < 85 && c.b > 55 && c.b < 145) {
                            sp.color = new cc.Color(__sk.cellRgb[0], __sk.cellRgb[1], __sk.cellRgb[2], c.a);
                          }
                        }
                      } catch (_e2) {}
                    };
                    setTimeout(tintCells, 120);
                    setTimeout(tintCells, 500);
                  }
                } catch (_e) {}
              });
            }
            return cc.game.run();
            });
          }
        }]);
        return Application;
      }());
    }
  };
});