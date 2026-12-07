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
              if (window.__OG_SCREW_SKIN && cc && cc.director) {
              var __sk = window.__OG_SCREW_SKIN;
              var recolorChrome = function () {
                try {
                  var scene = cc.director.getScene();
                  if (!scene) return;
                  var sprites = scene.getComponentsInChildren(cc.Sprite);
                  for (var i = 0; i < sprites.length; i++) {
                    var sp = sprites[i];
                    var c = sp.color;
                    if (!c) continue;
                    // Top bright cyan header bar (16, 221, 190)
                    if (Math.abs(c.r - 16) <= 12 && Math.abs(c.g - 221) <= 14 && Math.abs(c.b - 190) <= 14) {
                      sp.color = new cc.Color(__sk.header[0], __sk.header[1], __sk.header[2], c.a);
                    // Locked box teal (9, 123, 133)
                    } else if (Math.abs(c.r - 9) <= 12 && Math.abs(c.g - 123) <= 14 && Math.abs(c.b - 133) <= 14) {
                      sp.color = new cc.Color(__sk.locked[0], __sk.locked[1], __sk.locked[2], c.a);
                    // Bottom purple prop buttons (145, 77, 247)
                    } else if (Math.abs(c.r - 145) <= 14 && Math.abs(c.g - 77) <= 14 && Math.abs(c.b - 247) <= 14) {
                      sp.color = new cc.Color(__sk.propBtn[0], __sk.propBtn[1], __sk.propBtn[2], c.a);
                    }
                  }
                } catch (_e) {}
              };
              cc.director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH, function () {
                recolorChrome();
                setTimeout(recolorChrome, 180);
                setTimeout(recolorChrome, 600);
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