/*
 Copyright (c) 2018-2023 Xiamen Yaji Software Co., Ltd.

 https://www.cocos.com/

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights to
 use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 of the Software, and to permit persons to whom the Software is furnished to do so,
 subject to the following conditions:

 The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
*/

import { Vec2, Color, js, random, IColorLike, Vec4, clamp, toRadian, toDegree } from '../core';
import { vfmtPosUvColor, getComponentPerVertex } from '../2d/renderer/vertex-format';
import { PositionType, EmitterMode, SheetAnimMode, START_SIZE_EQUAL_TO_END_SIZE, START_RADIUS_EQUAL_TO_END_RADIUS } from './define';
import type { ParticleSystem2D } from './particle-system-2d';
import type { MeshRenderData } from '../2d/renderer/render-data';
import type { Particle2DAssembler } from './particle-system-2d-assembler';

const _pos = new Vec2();
const _tpa = new Vec2();
const _tpb = new Vec2();
const _tpc = new Vec2();
const _col = new Vec4();

const formatBytes = getComponentPerVertex(vfmtPosUvColor);

// In the Free mode to get emit real rotation in the world coordinate.
function getWorldRotation (node): number {
    let rotation = 0;
    let tempNode = node;
    while (tempNode) {
        rotation += tempNode.eulerAngles.z;
        tempNode = tempNode.parent;
    }
    return rotation;
}

class Particle {
    public pos = new Vec2(0, 0);
    public startPos = new Vec2(0, 0);
    public color = new Color(0, 0, 0, 255);
    public curColor = { r: 0, g: 0, b: 0, a: 255 };
    public deltaColor = { r: 0, g: 0, b: 0, a: 255 };
    public size = 0;
    public deltaSize = 0;
    public rotation = 0;
    public deltaRotation = 0;
    public timeToLive = 0;
    public startLife = 0;
    public frameIndex = 0;
    public height = 0;
    public heightVel = 0;
    public drawPos = new Vec2(0, 0);
    public aspectRatio = 1;
    // Mode A
    public dir = new Vec2(0, 0);
    public radialAccel = 0;
    public tangentialAccel = 0;
    // Mode B
    public angle = 0;
    public degreesPerSecond = 0;
    public radius = 0;
    public deltaRadius = 0;
}

class ParticlePool extends js.Pool<Particle> {
    public get (): Particle {
        return this._get() || new Particle();
    }
}

const pool = new ParticlePool((par: Particle): void => {
    par.pos.set(Vec2.ZERO);
    par.startPos.set(Vec2.ZERO);
    par.color.set(0, 0, 0, 255);
    par.curColor.r = par.curColor.g = par.curColor.b = 0;
    par.curColor.a = 255;
    par.deltaColor.r = par.deltaColor.g = par.deltaColor.b = 0;
    par.deltaColor.a = 255;
    par.size = 0;
    par.deltaSize = 0;
    par.rotation = 0;
    par.deltaRotation = 0;
    par.timeToLive = 0;
    par.startLife = 0;
    par.frameIndex = 0;
    par.height = 0;
    par.heightVel = 0;
    par.drawPos.set(Vec2.ZERO);
    par.aspectRatio = 1;
    // Mode A
    par.dir.set(Vec2.ZERO);
    par.radialAccel = 0;
    par.tangentialAccel = 0;
    // Mode B
    par.angle = 0;
    par.degreesPerSecond = 0;
    par.radius = 0;
    par.deltaRadius = 0;
}, 1024);

function writeTileUV (
    uv: number[],
    vbuf: Float32Array,
    offset: number,
    frameIndex: number,
    cols: number,
    rows: number,
): void {
    const col = frameIndex % cols;
    const row = Math.floor(frameIndex / cols);
    const s0 = col / cols;
    const s1 = (col + 1) / cols;
    const t0 = row / rows;
    const t1 = (row + 1) / rows;

    const blU = uv[0];
    const blV = uv[1];
    const brU = uv[2];
    const brV = uv[3];
    const tlU = uv[4];
    const tlV = uv[5];
    const trU = uv[6];
    const trV = uv[7];

    const top0U = tlU + (trU - tlU) * s0;
    const top0V = tlV + (trV - tlV) * s0;
    const top1U = tlU + (trU - tlU) * s1;
    const top1V = tlV + (trV - tlV) * s1;
    const bot0U = blU + (brU - blU) * s0;
    const bot0V = blV + (brV - blV) * s0;
    const bot1U = blU + (brU - blU) * s1;
    const bot1V = blV + (brV - blV) * s1;

    // bl (s0, t1)
    vbuf[offset + 3] = top0U + (bot0U - top0U) * t1;
    vbuf[offset + 4] = top0V + (bot0V - top0V) * t1;
    // br (s1, t1)
    vbuf[offset + 12] = top1U + (bot1U - top1U) * t1;
    vbuf[offset + 13] = top1V + (bot1V - top1V) * t1;
    // tl (s0, t0)
    vbuf[offset + 21] = top0U + (bot0U - top0U) * t0;
    vbuf[offset + 22] = top0V + (bot0V - top0V) * t0;
    // tr (s1, t0)
    vbuf[offset + 30] = top1U + (bot1U - top1U) * t0;
    vbuf[offset + 31] = top1V + (bot1V - top1V) * t0;
}

export class Simulator {
    public particles: Particle[] = [];
    public active = false;
    public uvFilled = 0;
    public finished = false;
    public renderData: MeshRenderData | null = null;
    private readyToPlay = true;
    private elapsed = 0;
    private emitCounter = 0;
    private _worldRotation = 0;
    private _parentAlpha = 0.0;
    private declare sys: ParticleSystem2D;

    constructor (system) {
        this.sys = system;
        this.particles = [];
        this.active = false;
        this.readyToPlay = true;
        this.finished = false;
        this.elapsed = 0;
        this.emitCounter = 0;
        this.uvFilled = 0;
        this._worldRotation = 0;
    }

    public stop (): void {
        this.active = false;
        this.readyToPlay = false;
        this.elapsed = this.sys.duration;
        this.emitCounter = 0;
    }

    public reset (): void {
        this.active = true;
        this.readyToPlay = true;
        this.elapsed = 0;
        this.emitCounter = 0;
        this.finished = false;
        const particles = this.particles;
        for (let id = 0; id < particles.length; ++id) pool.put(particles[id]);
        particles.length = 0;
        if (this.renderData) this.renderData.resize(0, 0);
    }

    public emitParticle (pos): void {
        const psys = this.sys;
        const particle = pool.get();
        this.particles.push(particle);

        // Init particle
        // timeToLive
        // no negative life. prevent division by 0
        particle.timeToLive = psys.life + psys.lifeVar * (random() - 0.5) * 2;
        const timeToLive = particle.timeToLive = Math.max(0, particle.timeToLive);
        particle.startLife = Math.max(0.0001, timeToLive);

        // position
        particle.pos.x = psys.sourcePos.x + psys.posVar.x * (random() - 0.5) * 2;
        particle.pos.y = psys.sourcePos.y + psys.posVar.y * (random() - 0.5) * 2;

        // Color
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let sa = 0;
        const startColor = psys.startColor;
        const startColorVar = psys.startColorVar;
        const endColor = psys.endColor;
        const endColorVar = psys.endColorVar;

        particle.curColor.r = sr = clamp(startColor.r + startColorVar.r * (random() - 0.5) * 2, 0, 255);
        particle.curColor.g = sg = clamp(startColor.g + startColorVar.g * (random() - 0.5) * 2, 0, 255);
        particle.curColor.b = sb = clamp(startColor.b + startColorVar.b * (random() - 0.5) * 2, 0, 255);
        particle.curColor.a = sa = clamp(startColor.a + startColorVar.a * (random() - 0.5) * 2, 0, 255);
        particle.deltaColor.r = (clamp(endColor.r + endColorVar.r * (random() - 0.5) * 2, 0, 255) - sr) / timeToLive;
        particle.deltaColor.g = (clamp(endColor.g + endColorVar.g * (random() - 0.5) * 2, 0, 255) - sg) / timeToLive;
        particle.deltaColor.b = (clamp(endColor.b + endColorVar.b * (random() - 0.5) * 2, 0, 255) - sb) / timeToLive;
        particle.deltaColor.a = (clamp(endColor.a + endColorVar.a * (random() - 0.5) * 2, 0, 255) - sa) / timeToLive;

        // size
        let startS = psys.startSize + psys.startSizeVar * (random() - 0.5) * 2;
        startS = Math.max(0, startS); // No negative value
        particle.size = startS;
        if (psys.endSize === START_SIZE_EQUAL_TO_END_SIZE) {
            particle.deltaSize = 0;
        } else {
            let endS = psys.endSize + psys.endSizeVar * (random() - 0.5) * 2;
            endS = Math.max(0, endS); // No negative values
            particle.deltaSize = (endS - startS) / timeToLive;
        }

        // rotation
        const startA = psys.startSpin + psys.startSpinVar * (random() - 0.5) * 2;
        const endA = psys.endSpin + psys.endSpinVar * (random() - 0.5) * 2;
        particle.rotation = startA;
        particle.deltaRotation = (endA - startA) / timeToLive;

        // position
        particle.startPos.x = pos.x;
        particle.startPos.y = pos.y;

        // aspect ratio & sprite-sheet animation state
        const sheetCols = Math.max(1, Math.floor(psys.sheetCols || 1));
        const sheetRows = Math.max(1, Math.floor(psys.sheetRows || 1));
        const totalTiles = sheetCols * sheetRows;
        const frameCount = psys.sheetFrameCount > 0
            ? Math.min(Math.floor(psys.sheetFrameCount), totalTiles)
            : totalTiles;
        particle.aspectRatio = totalTiles > 1
            ? (psys.aspectRatio || 1) * (sheetRows / sheetCols)
            : (psys.aspectRatio || 1);
        particle.frameIndex = (totalTiles > 1 && psys.sheetAnimMode === SheetAnimMode.RANDOM_FRAME)
            ? Math.floor(random() * frameCount)
            : 0;

        // 2.5D height / bounce initial state
        if (psys.enableBounce) {
            particle.height = Math.max(0, psys.startHeight + psys.startHeightVar * (random() - 0.5) * 2);
            particle.heightVel = psys.startHeightVel + psys.startHeightVelVar * (random() - 0.5) * 2;
        } else {
            particle.height = 0;
            particle.heightVel = 0;
        }

        // direction
        const a = toRadian(psys.angle + this._worldRotation + psys.angleVar * (random() - 0.5) * 2);
        // Mode Gravity: A
        if (psys.emitterMode === EmitterMode.GRAVITY) {
            const s = psys.speed + psys.speedVar * (random() - 0.5) * 2;
            // direction
            particle.dir.x = Math.cos(a);
            particle.dir.y = Math.sin(a);
            particle.dir.multiplyScalar(s);
            // radial accel
            particle.radialAccel = psys.radialAccel + psys.radialAccelVar * (random() - 0.5) * 2;
            // tangential accel
            particle.tangentialAccel = psys.tangentialAccel + psys.tangentialAccelVar * (random() - 0.5) * 2;
            // rotation is dir
            if (psys.rotationIsDir) {
                particle.rotation = -toDegree(Math.atan2(particle.dir.y, particle.dir.x));
            }
        } else {
            // Mode Radius: B
            // Set the default diameter of the particle from the source position
            const startRadius = psys.startRadius + psys.startRadiusVar * (random() - 0.5) * 2;
            const endRadius = psys.endRadius + psys.endRadiusVar * (random() - 0.5) * 2;
            particle.radius = startRadius;
            particle.deltaRadius = (psys.endRadius === START_RADIUS_EQUAL_TO_END_RADIUS) ? 0 : (endRadius - startRadius) / timeToLive;
            particle.angle = a;
            particle.degreesPerSecond = toRadian(psys.rotatePerS + psys.rotatePerSVar * (random() - 0.5) * 2);
        }
    }

    public emitBurst (count: number, pos?: { x: number; y: number }): number {
        const psys = this.sys;
        const node = psys.node;
        node.updateWorldTransform();
        if (psys.positionType === PositionType.FREE) {
            this._worldRotation = getWorldRotation(node);
            if (pos) {
                _pos.x = pos.x;
                _pos.y = pos.y;
            } else {
                const m = node.worldMatrix;
                _pos.x = m.m12;
                _pos.y = m.m13;
            }
        } else if (psys.positionType === PositionType.RELATIVE) {
            this._worldRotation = node.eulerAngles.z;
            _pos.x = pos ? pos.x : node.position.x;
            _pos.y = pos ? pos.y : node.position.y;
        } else {
            this._worldRotation = 0;
            _pos.x = pos ? pos.x : 0;
            _pos.y = pos ? pos.y : 0;
        }

        this.finished = false;
        if (!this.active) {
            this.readyToPlay = false;
        }

        let emitted = 0;
        while (emitted < count && this.particles.length < psys.totalParticles) {
            this.emitParticle(_pos);
            if (psys.positionType === PositionType.GROUPED && pos) {
                const p = this.particles[this.particles.length - 1];
                p.pos.x += pos.x;
                p.pos.y += pos.y;
            }
            emitted++;
        }
        return emitted;
    }

    public updateUVs (force?: boolean): void {
        const renderData = this.renderData;
        if (renderData && this.sys._renderSpriteFrame) {
            const vbuf = renderData.vData;
            const uv = this.sys._renderSpriteFrame.uv;

            const start = force ? 0 : this.uvFilled;
            const particleCount = this.particles.length;
            for (let i = start; i < particleCount; i++) {
                const offset = i * formatBytes * 4;
                vbuf[offset + 3] = uv[0];
                vbuf[offset + 4] = uv[1];
                vbuf[offset + 12] = uv[2];
                vbuf[offset + 13] = uv[3];
                vbuf[offset + 21] = uv[4];
                vbuf[offset + 22] = uv[5];
                vbuf[offset + 30] = uv[6];
                vbuf[offset + 31] = uv[7];
            }
            this.uvFilled = particleCount;
        }
    }

    public updateParticleBuffer (particle, pos, buffer, offset: number): void {
        const vbuf = buffer.vData;
        // const uintbuf = buffer._uintVData;

        const x: number = pos.x;
        const y: number = pos.y;
        let width = particle.size;
        let height = width;
        const aspectRatio = particle.aspectRatio;
        if (aspectRatio > 1) {
            height = width / aspectRatio;
        } else {
            width = height * aspectRatio;
        }
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        // pos
        if (particle.rotation) {
            const x1 = -halfWidth;
            const y1 = -halfHeight;
            const x2 = halfWidth;
            const y2 = halfHeight;
            const rad = -toRadian(particle.rotation as number);
            const cr = Math.cos(rad);
            const sr = Math.sin(rad);
            // bl
            vbuf[offset] = x1 * cr - y1 * sr + x;
            vbuf[offset + 1] = x1 * sr + y1 * cr + y;
            vbuf[offset + 2] = 0;
            // br
            vbuf[offset + 9] = x2 * cr - y1 * sr + x;
            vbuf[offset + 10] = x2 * sr + y1 * cr + y;
            vbuf[offset + 11] = 0;
            // tl
            vbuf[offset + 18] = x1 * cr - y2 * sr + x;
            vbuf[offset + 19] = x1 * sr + y2 * cr + y;
            vbuf[offset + 20] = 0;
            // tr
            vbuf[offset + 27] = x2 * cr - y2 * sr + x;
            vbuf[offset + 28] = x2 * sr + y2 * cr + y;
            vbuf[offset + 29] = 0;
        } else {
            // bl
            vbuf[offset] = x - halfWidth;
            vbuf[offset + 1] = y - halfHeight;
            vbuf[offset + 2] = 0;
            // br
            vbuf[offset + 9] = x + halfWidth;
            vbuf[offset + 10] = y - halfHeight;
            vbuf[offset + 11] = 0;
            // tl
            vbuf[offset + 18] = x - halfWidth;
            vbuf[offset + 19] = y + halfHeight;
            vbuf[offset + 20] = 0;
            // tr
            vbuf[offset + 27] = x + halfWidth;
            vbuf[offset + 28] = y + halfHeight;
            vbuf[offset + 29] = 0;
        }

        // normalize
        const pcol = particle.color as IColorLike;
        _col.x = pcol.r / 255;
        _col.y = pcol.g / 255;
        _col.z = pcol.b / 255;
        _col.w = pcol.a / 255;

        // color
        Vec4.toArray(vbuf, _col, offset + 5);
        Vec4.toArray(vbuf, _col, offset + 14);
        Vec4.toArray(vbuf, _col, offset + 23);
        Vec4.toArray(vbuf, _col, offset + 32);
    }

    private _updateColor (): void {
        const selfNode = this.sys.node;
        const parentNode = selfNode.parent;
        const uiProps = selfNode._uiProps;
        const parentOpacity = parentNode ? parentNode._uiProps.opacity : 1.0;
        this._parentAlpha = uiProps.localOpacity * parentOpacity;
    }

    public step (dt: number, speed = 1): void {
        const assembler = this.sys.assembler as Particle2DAssembler;
        const psys = this.sys;
        const node = psys.node;
        const particles = this.particles;
        dt = Math.min(dt, assembler.maxParticleDeltaTime) * speed;
        // Calculate pos
        node.updateWorldTransform();
        if (psys.positionType === PositionType.FREE) {
            this._worldRotation = getWorldRotation(node);
            const m =  node.worldMatrix;
            _pos.x = m.m12;
            _pos.y = m.m13;
        } else if (psys.positionType === PositionType.RELATIVE) {
            this._worldRotation = node.eulerAngles.z;
            _pos.x = node.position.x;
            _pos.y = node.position.y;
        } else {
            this._worldRotation = 0;
        }

        // Emission
        if (this.active && psys.emissionRate) {
            const rate = 1.0 / psys.emissionRate;
            // issue #1201, prevent bursts of particles, due to too high emitCounter
            if (particles.length < psys.totalParticles) this.emitCounter += dt;

            while ((particles.length < psys.totalParticles) && (this.emitCounter > rate)) {
                this.emitParticle(_pos);
                this.emitCounter -= rate;
            }

            this.elapsed += dt;
            if (psys.duration !== -1 && psys.duration < this.elapsed) {
                psys.stopSystem();
            }
        }

        // Request buffer for particles
        const renderData = this.renderData;
        if (!renderData) return;
        const particleCount = particles.length;
        renderData.reset();
        this.requestData(particleCount * 4, particleCount * 6);

        // Fill up uvs
        const sheetCols = Math.max(1, Math.floor(psys.sheetCols || 1));
        const sheetRows = Math.max(1, Math.floor(psys.sheetRows || 1));
        const useSheetAnim = sheetCols > 1 || sheetRows > 1;
        const totalTiles = sheetCols * sheetRows;
        const sheetFrameCount = psys.sheetFrameCount > 0
            ? Math.min(Math.floor(psys.sheetFrameCount), totalTiles)
            : totalTiles;
        const baseUv = this.sys._renderSpriteFrame ? this.sys._renderSpriteFrame.uv : null;
        if (!useSheetAnim && particleCount > this.uvFilled) {
            this.updateUVs();
        }

        this._updateColor();

        // Used to reduce memory allocation / creation within the loop
        let particleIdx = 0;
        while (particleIdx < particles.length) {
            // Reset temporary vectors
            _tpa.x = _tpa.y = _tpb.x = _tpb.y = _tpc.x = _tpc.y = 0;

            const particle = particles[particleIdx];

            // life
            particle.timeToLive -= dt;
            if (particle.timeToLive > 0) {
                // Mode A: gravity, direction, tangential accel & radial accel
                if (psys.emitterMode === EmitterMode.GRAVITY) {
                    const tmp = _tpc;
                    const radial = _tpa;
                    const tangential = _tpb;

                    // radial acceleration
                    if (particle.pos.x || particle.pos.y) {
                        radial.set(particle.pos);
                        radial.normalize();
                    }
                    tangential.set(radial);
                    radial.multiplyScalar(particle.radialAccel);

                    // tangential acceleration
                    const newy = tangential.x;
                    tangential.x = -tangential.y;
                    tangential.y = newy;

                    tangential.multiplyScalar(particle.tangentialAccel);

                    tmp.set(radial);
                    tmp.add(tangential);
                    tmp.add(psys.gravity);
                    tmp.multiplyScalar(dt);
                    particle.dir.add(tmp);

                    tmp.set(particle.dir);
                    tmp.multiplyScalar(dt);
                    particle.pos.add(tmp);
                } else {
                    // Mode B: radius movement
                    // Update the angle and radius of the particle.
                    particle.angle += particle.degreesPerSecond * dt;
                    particle.radius += particle.deltaRadius * dt;

                    particle.pos.x = -Math.cos(particle.angle) * particle.radius;
                    particle.pos.y = -Math.sin(particle.angle) * particle.radius;
                }

                // color
                particle.curColor.r += particle.deltaColor.r * dt;
                particle.curColor.g += particle.deltaColor.g * dt;
                particle.curColor.b += particle.deltaColor.b * dt;
                particle.curColor.a += particle.deltaColor.a * dt;

                particle.color.r = particle.curColor.r;
                particle.color.g = particle.curColor.g;
                particle.color.b = particle.curColor.b;
                particle.color.a = particle.curColor.a * this._parentAlpha;

                // size
                particle.size += particle.deltaSize * dt;
                if (particle.size < 0) {
                    particle.size = 0;
                }

                // angle
                particle.rotation += particle.deltaRotation * dt;

                // 2.5D vertical height / bounce
                if (psys.enableBounce) {
                    particle.heightVel -= psys.bounceGravity * dt;
                    particle.height += particle.heightVel * dt;
                    if (particle.height <= 0) {
                        particle.height = 0;
                        if (particle.heightVel < 0) {
                            const damping = clamp(psys.bounceDamping, 0, 1);
                            const friction = clamp(psys.bounceFriction, 0, 1);
                            particle.heightVel = -particle.heightVel * damping;
                            if (particle.heightVel < 8) {
                                particle.heightVel = 0;
                            }
                            particle.dir.multiplyScalar(friction);
                            particle.deltaRotation *= friction;
                        }
                    }
                }

                // update values in quad buffer
                const newPos = _tpa;
                newPos.set(particle.pos);
                if (psys.positionType !== PositionType.GROUPED) {
                    newPos.add(particle.startPos);
                }
                if (psys.enableBounce) {
                    newPos.y += particle.height;
                }

                const offset = formatBytes * particleIdx * 4;
                this.updateParticleBuffer(particle, newPos, renderData, offset);

                if (useSheetAnim && baseUv && baseUv.length >= 8) {
                    let frameIdx = 0;
                    if (psys.sheetAnimMode === SheetAnimMode.FPS) {
                        const age = Math.max(0, particle.startLife - particle.timeToLive);
                        const raw = Math.floor(age * Math.max(0.001, psys.sheetFps));
                        frameIdx = psys.sheetLoop ? (raw % sheetFrameCount) : Math.min(sheetFrameCount - 1, raw);
                    } else if (psys.sheetAnimMode === SheetAnimMode.RANDOM_FRAME) {
                        frameIdx = clamp(particle.frameIndex, 0, sheetFrameCount - 1);
                    } else {
                        const progress = clamp(1 - particle.timeToLive / particle.startLife, 0, 0.999999);
                        frameIdx = Math.floor(progress * sheetFrameCount);
                    }
                    writeTileUV(baseUv, renderData.vData, offset, frameIdx, sheetCols, sheetRows);
                }

                // update particle counter
                ++particleIdx;
            } else {
                // life < 0
                const deadParticle = particles[particleIdx];
                if (particleIdx !== particles.length - 1) {
                    particles[particleIdx] = particles[particles.length - 1];
                }
                pool.put(deadParticle);
                particles.length--;
                renderData.resize(renderData.vertexCount - 4, renderData.indexCount - 6);
            }
        }

        renderData.material = this.sys.getRenderMaterial(0); // hack
        renderData.frame = this.sys._renderSpriteFrame; // hack
        renderData.setRenderDrawInfoAttributes();

        if (particles.length === 0 && !this.active && !this.readyToPlay) {
            this.finished = true;
            psys._finishedSimulation();
        }
    }

    requestData (vertexCount: number, indexCount: number): void {
        if (!this.renderData) return;
        let offset = this.renderData.indexCount;
        this.renderData.request(vertexCount, indexCount);
        const count = this.renderData.indexCount / 6;
        const buffer = this.renderData.iData;
        for (let i = offset; i < count; i++) {
            const vId = i * 4;
            buffer[offset++] = vId;
            buffer[offset++] = vId + 1;
            buffer[offset++] = vId + 2;
            buffer[offset++] = vId + 1;
            buffer[offset++] = vId + 3;
            buffer[offset++] = vId + 2;
        }
    }

    public initDrawInfo (): void {
        this.renderData?.setRenderDrawInfoAttributes();
    }
}
