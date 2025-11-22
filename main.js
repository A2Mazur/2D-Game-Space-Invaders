(() => {
    const canvas = document.getElementById('game');
    const ctx = canvas?.getContext('2d');
    const hud = {
        score: document.getElementById('score'),
        lives: document.getElementById('lives'),
        status: document.getElementById('status'),
    };

    if (!canvas || !ctx || !hud.score || !hud.lives || !hud.status) {
        throw new Error('Не удалось инициализировать canvas');
    }

    const DEBUG = false;

    const GameConfig = Object.freeze({
        canvas: {
            width: 720,
            height: 960,
        },
        player: {
            width: 42,
            height: 22,
            speed: 280,
            lives: 3,
            cooldown: 0.35, // секунды между выстрелами
            bulletSpeed: -500,
        },
        enemy: {
            width: 36,
            height: 24,
        },
        fleet: {
            cols: 7,
            rows: 4,
            hSpacing: 14,
            vSpacing: 12,
            startX: 48,
            startY: 64,
            speedX: 60,
            stepDown: 18,
            speedIncrement: 8,
            shootInterval: 1.2, // базовый интервал для попыток выстрела
            shootChance: 0.18,  // вероятность выстрела при срабатывании таймера
        },
        bullets: {
            width: 4,
            height: 12,
            playerSpeed: -500,
            enemySpeed: 260,
            superWidth: 14,
            superHeight: 28,
            superSpeed: -700,
            superChargeMax: 5,
        },
        colors: {
            background: '#060812',
            player: '#3de5ff',
            enemy: '#f2a516',
            enemyAlt: '#ff5f5f',
            bulletPlayer: '#7fffd4',
            bulletEnemy: '#ff9f43',
            bulletSuper: '#9ff9ff',
            flash: '#ffffff',
            star1: 'rgba(180, 220, 255, 0.8)',
            star2: 'rgba(255, 200, 240, 0.8)',
            vignette: 'rgba(0, 0, 0, 0.24)',
        },
        stars: {
            layers: [
                { count: 70, speed: 18, radius: 1.2 },
                { count: 50, speed: 32, radius: 1.6 },
                { count: 22, speed: 48, radius: 2.2 },
            ],
        },
        shake: {
            amount: 6,
            duration: 0.4,
        },
    });

    const debugLog = (...args) => {
        if (DEBUG) console.log('[DEBUG]', ...args);
    };

    // Утилиты для будущей логики игры.
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const randRange = (min, max) => Math.random() * (max - min) + min;
    const randChance = (probability) => Math.random() < probability;
    const isCollidingAABB = (a, b) => (
        a.x < b.x + b.w &&
        a.x + a.w > b.x &&
        a.y < b.y + b.h &&
        a.y + a.h > b.y
    );

    class Input {
        constructor() {
            this.keys = new Set();
            this._onKeyDown = this.onKeyDown.bind(this);
            this._onKeyUp = this.onKeyUp.bind(this);
            window.addEventListener('keydown', this._onKeyDown);
            window.addEventListener('keyup', this._onKeyUp);
        }

        normalizeKey(rawKey) {
            if (rawKey === ' ') return 'Space';
            if (rawKey === 'Spacebar') return 'Space';
            if (typeof rawKey === 'string' && rawKey.length === 1) {
                return rawKey.toLowerCase();
            }
            return rawKey;
        }

        onKeyDown(event) {
            const key = this.normalizeKey(event.key);
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'd', 'Enter', 'Space'].includes(key)) {
                event.preventDefault();
                this.keys.add(key);
            }
        }

        onKeyUp(event) {
            const key = this.normalizeKey(event.key);
            this.keys.delete(key);
        }

        isDown(key) {
            return this.keys.has(key);
        }

        destroy() {
            window.removeEventListener('keydown', this._onKeyDown);
            window.removeEventListener('keyup', this._onKeyUp);
            this.keys.clear();
        }
    }

    class Sound {
        constructor() {
            this.ctx = null;
        }

        unlock() {
            if (!this.ctx) {
                try {
                    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
                } catch (e) {
                    this.ctx = null;
                }
            }
            if (this.ctx && this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }
        }

        play({ freq = 440, duration = 0.08, type = 'sine', volume = 0.2, decay = 0.3 } = {}) {
            if (!this.ctx) return;
            const t0 = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = type;
            osc.frequency.setValueAtTime(freq, t0);
            gain.gain.setValueAtTime(volume, t0);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration + decay);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t0);
            osc.stop(t0 + duration + decay);
        }

        shootPlayer() {
            this.play({ freq: 900, duration: 0.05, type: 'triangle', volume: 0.25, decay: 0.15 });
        }

        shootEnemy() {
            this.play({ freq: 520, duration: 0.07, type: 'sawtooth', volume: 0.2, decay: 0.18 });
        }

        hitEnemy() {
            this.play({ freq: 320, duration: 0.06, type: 'square', volume: 0.22, decay: 0.22 });
        }

        hitPlayer() {
            this.play({ freq: 140, duration: 0.12, type: 'sawtooth', volume: 0.3, decay: 0.25 });
        }
    }

    class Player {
        constructor(config) {
            this.w = config.player.width;
            this.h = config.player.height;
            this.speed = config.player.speed;
            this.lives = config.player.lives;
            this.cooldown = config.player.cooldown;
            this.fireTimer = 0;
            this.hitTimer = 0;
            this.x = (config.canvas.width - this.w) / 2;
            this.y = config.canvas.height - this.h - 24;
        }

        update(dt, input, addBullet, config) {
            const moveLeft = input.isDown('ArrowLeft') || input.isDown('a');
            const moveRight = input.isDown('ArrowRight') || input.isDown('d');
            let dir = 0;
            if (moveLeft) dir -= 1;
            if (moveRight) dir += 1;

            this.x += dir * this.speed * dt;
            this.x = clamp(this.x, 0, config.canvas.width - this.w);

            if (this.fireTimer > 0) {
                this.fireTimer = Math.max(0, this.fireTimer - dt);
            }

            if (this.hitTimer > 0) {
                this.hitTimer = Math.max(0, this.hitTimer - dt);
            }

            if (input.isDown('Space')) {
                this.shoot(addBullet, config);
            }
        }

        shoot(addBullet, config) {
            if (this.fireTimer > 0) return;
            this.fireTimer = this.cooldown;
            const bullet = {
                x: this.x + this.w / 2 - config.bullets.width / 2,
                y: this.y - config.bullets.height,
                w: config.bullets.width,
                h: config.bullets.height,
                vy: config.bullets.playerSpeed,
                from: 'player',
            };
            addBullet(bullet);
        }

        takeHit() {
            this.lives = Math.max(0, this.lives - 1);
            this.hitTimer = 0.25;
            return this.lives;
        }

        draw(ctx, color) {
            ctx.save();
            ctx.shadowColor = color;
            ctx.shadowBlur = 12;
            ctx.fillStyle = this.hitTimer > 0 ? GameConfig.colors.flash : color;
            ctx.fillRect(this.x, this.y, this.w, this.h);
            ctx.restore();
        }
    }

    class Projectile {
        constructor({ x, y, w, h, vy, from, superShot = false }) {
            this.x = x;
            this.y = y;
            this.w = w;
            this.h = h;
            this.vy = vy;
            this.from = from; // 'player' | 'enemy'
            this.superShot = superShot;
        }

        update(dt, canvasHeight) {
            this.y += this.vy * dt;
            return this.y + this.h >= 0 && this.y <= canvasHeight;
        }

        draw(ctx, colors) {
            const color = this.superShot ? colors.bulletSuper : (this.from === 'player' ? colors.bulletPlayer : colors.bulletEnemy);
            ctx.save();
            ctx.shadowColor = color;
            ctx.shadowBlur = this.superShot ? 14 : 8;
            ctx.fillStyle = color;
            ctx.fillRect(this.x, this.y, this.w, this.h);
            ctx.restore();
        }
    }

    class Enemy {
        constructor({ x, y, w, h, row }) {
            this.x = x;
            this.y = y;
            this.w = w;
            this.h = h;
            this.row = row;
            this.alive = true;
            this.flashTimer = 0;
            this.hp = 1;
        }

        draw(ctx, colors) {
            const useAlt = this.row % 2 === 0;
            ctx.save();
            ctx.shadowColor = useAlt ? colors.enemyAlt : colors.enemy;
            ctx.shadowBlur = 10;
            if (this.flashTimer > 0) {
                ctx.fillStyle = colors.flash;
            } else {
                ctx.fillStyle = useAlt ? colors.enemyAlt : colors.enemy;
            }
            ctx.fillRect(this.x, this.y, this.w, this.h);
            ctx.restore();
        }
    }

    class EnemyFleet {
        constructor(config) {
            this.config = config;
            this.enemies = [];
            this.dir = 1;
            this.speedX = config.fleet.speedX;
            this.stepDown = config.fleet.stepDown;
            this.shootTimer = config.fleet.shootInterval;
            this.bossMode = false;
            this.buildGrid();
        }

        buildGrid() {
            const { fleet, enemy } = this.config;
            this.enemies = [];
            if (fleet.rows === -1) {
                // Boss: одиночная цель
                const boss = new Enemy({
                    x: this.config.canvas.width / 2 - enemy.width * 1.8,
                    y: fleet.startY,
                    w: enemy.width * 3.6,
                    h: enemy.height * 2.6,
                    row: 0,
                });
                boss.hp = 12;
                this.enemies.push(boss);
                this.bossMode = true;
            } else {
                for (let row = 0; row < fleet.rows; row += 1) {
                    for (let col = 0; col < fleet.cols; col += 1) {
                        const x = fleet.startX + col * (enemy.width + fleet.hSpacing);
                        const y = fleet.startY + row * (enemy.height + fleet.vSpacing);
                        this.enemies.push(new Enemy({ x, y, w: enemy.width, h: enemy.height, row }));
                    }
                }
                this.bossMode = false;
            }
        }

        update(dt, canvasWidth, tryShoot) {
            if (!dt) return;

            for (const enemy of this.enemies) {
                if (enemy.flashTimer > 0) enemy.flashTimer = Math.max(0, enemy.flashTimer - dt);
            }

            const moveX = this.dir * this.speedX * dt;
            for (const enemy of this.enemies) {
                if (!enemy.alive) continue;
                enemy.x += moveX;
            }

            let minX = Infinity;
            let maxX = -Infinity;
            for (const enemy of this.enemies) {
                if (!enemy.alive) continue;
                minX = Math.min(minX, enemy.x);
                maxX = Math.max(maxX, enemy.x + enemy.w);
            }

            if (minX === Infinity) return; // нет живых врагов

            const hitLeft = minX < 0;
            const hitRight = maxX > canvasWidth;
            if (hitLeft || hitRight) {
                this.dir *= -1;
                for (const enemy of this.enemies) {
                    if (!enemy.alive) continue;
                    enemy.y += this.stepDown;
                    // откат движения по X, затем шаг в новую сторону на оставшуюся величину.
                    enemy.x += -moveX + this.dir * Math.abs(moveX);
                }
                this.speedX += this.config.fleet.speedIncrement;
            }

            this.shootTimer -= dt;
            if (this.shootTimer <= 0) {
                this.shootTimer = this.config.fleet.shootInterval;
                if (randChance(this.config.fleet.shootChance)) {
                    const shooters = this.enemies.filter((e) => e.alive);
                    if (shooters.length > 0) {
                        const shooter = shooters[Math.floor(Math.random() * shooters.length)];
                        debugLog('Enemy shot from', shooter.x, shooter.y);
                        tryShoot(shooter);
                    }
                }
            }
        }

        draw(ctx, colors) {
            for (const enemy of this.enemies) {
                if (!enemy.alive) continue;
                enemy.draw(ctx, colors);
            }
        }
    }

    // Синхронизируем атрибуты канваса с конфигурацией.
    canvas.width = GameConfig.canvas.width;
    canvas.height = GameConfig.canvas.height;

    class Game {
        constructor(ctx2d, hudRefs) {
            this.ctx = ctx2d;
            this.canvas = ctx2d.canvas;
            this.hud = hudRefs;
            this.running = false;
            this.state = 'menu'; // 'menu' | 'running' | 'win' | 'lose'
            this.lastTime = 0;
            this.score = 0;
            this.input = new Input();
            this._startLatch = false;
            this.runCount = 0; // для опционального усложнения
            this.stars = this.createStars();
            this.frameDt = 0;
            this.level = 1;
            this.currentFleetConfig = GameConfig;
            this.sound = new Sound();
            this.superCharge = 0;
            this._superLatch = false;

            this.player = null;
            this.fleet = null;
            this.playerBullets = [];
            this.enemyBullets = [];

            this._loop = this.loop.bind(this);
        }

        createStars() {
            const stars = [];
            GameConfig.stars.layers.forEach((layer, idx) => {
                for (let i = 0; i < layer.count; i += 1) {
                    stars.push({
                        x: Math.random() * GameConfig.canvas.width,
                        y: Math.random() * GameConfig.canvas.height,
                        speed: layer.speed,
                        r: layer.radius,
                        layer: idx,
                    });
                }
            });
            return stars;
        }

        getLevelConfig(level) {
            const base = GameConfig;
            const fleet = { ...base.fleet };
            const isBoss = level % 3 === 0;
            if (isBoss) {
                fleet.rows = -1; // маркер босса
                fleet.cols = 1;
            } else {
                fleet.cols = Math.min(base.fleet.cols + Math.floor((level - 1) / 2), 10);
                fleet.rows = Math.min(base.fleet.rows + Math.floor((level - 1) / 3), 6);
            }
            fleet.speedX = base.fleet.speedX + (level - 1) * 12;
            fleet.stepDown = base.fleet.stepDown + Math.min(12, (level - 1) * 1.5);
            fleet.shootInterval = Math.max(0.6, base.fleet.shootInterval - 0.06 * (level - 1));
            fleet.shootChance = Math.min(0.48, base.fleet.shootChance + 0.02 * (level - 1));
            return {
                ...base,
                fleet,
            };
        }

        reset() {
            this.score = 0;
            this.playerBullets = [];
            this.enemyBullets = [];
            this.player = new Player(GameConfig);
            this.currentFleetConfig = this.getLevelConfig(this.level);
            this.fleet = new EnemyFleet(this.currentFleetConfig);
            this.superCharge = 0;
            this._superLatch = false;
            const statusText = this.state === 'running'
                ? `Уровень ${this.level}${this.fleet.bossMode ? ' · БОСС' : ''}`
                : `Нажмите Space или Enter для старта (уровень ${this.level})`;
            this.syncHud({ status: statusText, lives: GameConfig.player.lives, score: this.score });
        }

        start() {
            this.state = 'menu';
            this.reset();
            this.running = true;
            this.lastTime = 0;
            requestAnimationFrame(this._loop);
        }

        update(dt) {
            if (!dt) return;
            this.frameDt = dt;

            const startPressed = this.input.isDown('Enter') || this.input.isDown('Space');

            if (this.state !== 'running') {
                if (startPressed && !this._startLatch) {
                    this.sound.unlock();
                    if (this.state === 'win') {
                        this.level += 1;
                    } else if (this.state === 'lose') {
                        this.level = 1;
                    } else if (this.state === 'menu') {
                        this.level = this.level || 1;
                    }
                    this.state = 'running';
                    this.reset();
                    this.runCount += 1;
                    debugLog('State -> running');
                }
                this._startLatch = startPressed;
                return;
            }

            const addPlayerBullet = (bullet) => {
                this.playerBullets.push(new Projectile(bullet));
                this.sound.shootPlayer();
            };
            const addEnemyBullet = (bullet) => {
                this.enemyBullets.push(new Projectile(bullet));
                this.sound.shootEnemy();
            };

            const trySuperShot = () => {
            const superReady = this.superCharge >= GameConfig.bullets.superChargeMax;
            const superPressed = this.input.isDown('Shift') || this.input.isDown('ShiftLeft') || this.input.isDown('ShiftRight');
            if (!superPressed) {
                this._superLatch = false;
                return;
            }
                if (superReady && !this._superLatch) {
                    this._superLatch = true;
                    this.superCharge = 0;
                    const bullet = {
                        x: this.player.x + this.player.w / 2 - GameConfig.bullets.superWidth / 2,
                        y: this.player.y - GameConfig.bullets.superHeight,
                        w: GameConfig.bullets.superWidth,
                        h: GameConfig.bullets.superHeight,
                        vy: GameConfig.bullets.superSpeed,
                        from: 'player',
                        superShot: true,
                    };
                    this.playerBullets.push(new Projectile(bullet));
                    this.sound.play({ freq: 280, duration: 0.15, type: 'sawtooth', volume: 0.3, decay: 0.35 });
                }
            };

            if (this.player) {
                this.player.update(dt, this.input, addPlayerBullet, GameConfig);
            }

            trySuperShot();

            if (this.fleet) {
                this.fleet.update(dt, this.canvas.width, (enemy) => {
                    const bullet = {
                        x: enemy.x + enemy.w / 2 - GameConfig.bullets.width / 2,
                        y: enemy.y + enemy.h,
                        w: GameConfig.bullets.width,
                        h: GameConfig.bullets.height,
                        vy: GameConfig.bullets.enemySpeed,
                        from: 'enemy',
                    };
                    addEnemyBullet(bullet);
                });
            }

            this.playerBullets = this.playerBullets.filter((b) => b.update(dt, this.canvas.height));
            this.enemyBullets = this.enemyBullets.filter((b) => b.update(dt, this.canvas.height));

            // Коллизии пуль игрока с врагами
            if (this.fleet) {
                for (const bullet of this.playerBullets) {
                    if (bullet.from !== 'player') continue;
                    for (const enemy of this.fleet.enemies) {
                        if (!enemy.alive) continue;
                        if (isCollidingAABB(
                            { x: bullet.x, y: bullet.y, w: bullet.w, h: bullet.h },
                            { x: enemy.x, y: enemy.y, w: enemy.w, h: enemy.h },
                        )) {
                            enemy.alive = false;
                            bullet._dead = true;
                            this.score += 100;
                            enemy.flashTimer = 0.15;
                            this.superCharge = Math.min(GameConfig.bullets.superChargeMax, this.superCharge + 1);
                            this.sound.hitEnemy();
                            debugLog('Enemy hit', enemy.x, enemy.y);
                            if (!bullet.superShot) break;
                        }
                    }
                }
            }

            // Коллизии пуль врагов с игроком
            if (this.player) {
                for (const bullet of this.enemyBullets) {
                    if (bullet.from !== 'enemy') continue;
                    if (isCollidingAABB(
                        { x: bullet.x, y: bullet.y, w: bullet.w, h: bullet.h },
                        { x: this.player.x, y: this.player.y, w: this.player.w, h: this.player.h },
                    )) {
                        bullet._dead = true;
                        this.player.takeHit();
                        this.syncHud({ lives: this.player.lives, score: this.score });
                        this.sound.hitPlayer();
                        debugLog('Player hit, lives:', this.player.lives);
                    }
                }
            }

            this.playerBullets = this.playerBullets.filter((b) => !b._dead);
            this.enemyBullets = this.enemyBullets.filter((b) => !b._dead);
            if (this.fleet) {
                this.fleet.enemies = this.fleet.enemies.filter((e) => e.alive);
            }

            if (this.fleet && this.fleet.enemies.length === 0) {
                this.state = 'win';
                this._startLatch = false;
                this.syncHud({
                    status: `Уровень ${this.level} пройден! Space/Enter — следующий`,
                    score: this.score,
                    lives: this.player?.lives ?? GameConfig.player.lives,
                });
                debugLog('State -> win');
                return;
            }

            if (this.fleet) {
                const deepest = Math.max(...this.fleet.enemies.map((e) => e.y + e.h));
                const loseLine = this.canvas.height - GameConfig.player.height * 3;
                if (deepest >= loseLine) {
                    this.state = 'lose';
                    this._startLatch = false;
                    this.syncHud({ status: 'Проигрыш! Враги достигли низа. Space/Enter — рестарт', score: this.score, lives: this.player?.lives ?? GameConfig.player.lives });
                    debugLog('State -> lose (reach bottom)');
                    return;
                }
            }

            if (this.player && this.player.lives <= 0) {
                this.state = 'lose';
                this._startLatch = false;
                this.syncHud({ status: 'Проигрыш! Space/Enter — рестарт', score: this.score, lives: this.player.lives });
                debugLog('State -> lose (no lives)');
                return;
            }

            const superText = this.superCharge >= GameConfig.bullets.superChargeMax
                ? 'Супер готов (Shift)'
                : `Супер: ${this.superCharge}/${GameConfig.bullets.superChargeMax}`;
            this.syncHud({
                score: this.score,
                lives: this.player?.lives ?? GameConfig.player.lives,
                status: `Уровень ${this.level} · ${superText}`,
            });
        }

        draw() {
            const { ctx } = this;
            ctx.fillStyle = GameConfig.colors.background;
            ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

            if (this.stars.length) {
                for (const star of this.stars) {
                    const layerCfg = GameConfig.stars.layers[star.layer] || GameConfig.stars.layers[0];
                    star.y += (layerCfg.speed || star.speed) * (this.frameDt || 0);
                    if (star.y > this.canvas.height) star.y = -2;
                    ctx.save();
                    ctx.beginPath();
                    ctx.fillStyle = Math.random() > 0.5 ? GameConfig.colors.star1 : GameConfig.colors.star2;
                    ctx.shadowColor = ctx.fillStyle;
                    ctx.shadowBlur = 6;
                    ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }
            }

            // Визуальная заглушка (деликатный прямоугольник) показывающая, что цикл работает.
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
            ctx.lineWidth = 2;
            ctx.strokeRect(12, 12, this.canvas.width - 24, this.canvas.height - 24);
            ctx.restore();

            // Лёгкий виньеточный слой для глубины
            const vignette = ctx.createRadialGradient(
                this.canvas.width / 2,
                this.canvas.height / 2,
                this.canvas.width * 0.1,
                this.canvas.width / 2,
                this.canvas.height / 2,
                this.canvas.width * 0.6
            );
            vignette.addColorStop(0, 'rgba(0,0,0,0)');
            vignette.addColorStop(1, GameConfig.colors.vignette);
            ctx.fillStyle = vignette;
            ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

            if (this.fleet) {
                this.fleet.draw(ctx, GameConfig.colors);
            }

            if (this.player) {
                this.player.draw(ctx, GameConfig.colors.player);
            }

            for (const bullet of this.playerBullets) {
                bullet.draw(ctx, GameConfig.colors);
            }
            for (const bullet of this.enemyBullets) {
                bullet.draw(ctx, GameConfig.colors);
            }
        }

        loop(timestamp) {
            if (!this.running) return;
            const dt = this.lastTime ? (timestamp - this.lastTime) / 1000 : 0;
            this.lastTime = timestamp;

            this.update(dt);
            this.draw();

            requestAnimationFrame(this._loop);
        }

        syncHud({ score = this.score, lives = GameConfig.player.lives, status = '' } = {}) {
            this.score = score;
            this.hud.score.textContent = String(score);
            this.hud.lives.textContent = String(lives);
            if (status) this.hud.status.textContent = status;
        }
    }

    const game = new Game(ctx, hud);
    game.start();

    // Экспортируем конфиг и утилиты в область видимости браузера.
    window.GameConfig = GameConfig;
    window.Input = Input;
    window.Utils = {
        clamp,
        randRange,
        randChance,
        isCollidingAABB,
    };
    window.Game = Game;
    window.game = game;
    window.EnemyFleet = EnemyFleet;
    window.Enemy = Enemy;
    window.Projectile = Projectile;
})();
