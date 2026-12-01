import { Material } from '../../cocos/asset/assets';
import { SpriteFrame } from '../../cocos/2d/assets/sprite-frame';
import { DynamicAtlasManager } from '../../cocos/2d/utils/dynamic-atlas/atlas-manager';
import { Vec4 } from '../../cocos/core';
import { ParticleSystem2D, SheetAnimMode } from '../../cocos/particle-2d';
import { ParticleSystem, TextureAnimationModule, CurveRange } from '../../cocos/particle';
import { BlitScreen } from '../../cocos/rendering/post-process/components/blit-screen';
import { Bloom } from '../../cocos/rendering/post-process/components/bloom';
import { PostProcess } from '../../cocos/rendering/post-process/components/post-process';
import { BlitScreenPass } from '../../cocos/rendering/post-process/passes/blit-screen-pass';
import { BloomPass } from '../../cocos/rendering/post-process/passes/bloom-pass';
import { passContext } from '../../cocos/rendering/post-process/utils/pass-context';
import { Node } from '../../cocos/scene-graph';

function makeFakeRenderData () {
    let vData = new Float32Array(0);
    let iData = new Uint16Array(0);
    return {
        get vData () { return vData; },
        get iData () { return iData; },
        vertexCount: 0,
        indexCount: 0,
        material: null as any,
        frame: null as any,
        reset () {
            this.vertexCount = 0;
            this.indexCount = 0;
        },
        resize (vCount: number, iCount: number) {
            this.vertexCount = Math.max(0, vCount);
            this.indexCount = Math.max(0, iCount);
        },
        request (vCount: number, iCount: number) {
            const neededV = (this.vertexCount + vCount) * 9;
            if (vData.length < neededV) {
                const next = new Float32Array(neededV);
                next.set(vData);
                vData = next;
            }
            const neededI = this.indexCount + iCount;
            if (iData.length < neededI) {
                const next = new Uint16Array(neededI);
                next.set(iData);
                iData = next;
            }
            this.vertexCount += vCount;
            this.indexCount += iCount;
        },
        setRenderDrawInfoAttributes () {},
    };
}

describe('HD-2D Pixel Art & pixelfx Engine Capabilities (A, B, C)', () => {
    afterEach(() => {
        PostProcess.all.length = 0;
        passContext.postProcess = undefined;
        jest.restoreAllMocks();
    });

    describe('Capability A: ParticleSystem2D pixelfx sheet animation, emitBurst & 2.5D bounce', () => {
        test('emitBurst spawns particles at arbitrary world coordinates and respects totalParticles cap', () => {
            const node = new Node('Burst2D');
            const ps = node.addComponent(ParticleSystem2D);
            ps.custom = true;
            ps.playOnLoad = false;
            ps.emissionRate = 0;
            ps.totalParticles = 10;
            ps.life = 1.0;
            ps.lifeVar = 0;
            ps.posVar.set(0, 0);
            ps.speed = 0;
            ps.speedVar = 0;
            ps.positionType = ParticleSystem2D.PositionType.FREE;

            const emitted1 = ps.emitBurst(6, { x: 120, y: -45 });
            expect(emitted1).toBe(6);
            expect(ps.particleCount).toBe(6);

            const emitted2 = ps.emitBurst(8, { x: -30, y: 80 });
            expect(emitted2).toBe(4);
            expect(ps.particleCount).toBe(10);

            const sim = (ps as any)._simulator;
            expect(sim.particles[0].startPos.x).toBe(120);
            expect(sim.particles[0].startPos.y).toBe(-45);
            expect(sim.particles[9].startPos.x).toBe(-30);
            expect(sim.particles[9].startPos.y).toBe(80);
            node.destroy();
        });

        test('sprite-sheet grid animation slices partial-row pixelfx sheets cleanly without empty trailing frames', () => {
            const node = new Node('PixelfxSheet2D');
            const ps = node.addComponent(ParticleSystem2D);
            ps.custom = true;
            ps.playOnLoad = false;
            ps.emissionRate = 0;
            ps.totalParticles = 8;
            ps.life = 1.0;
            ps.lifeVar = 0;
            ps.startSize = 32;
            ps.startSizeVar = 0;
            ps.endSize = 32;
            ps.speed = 0;
            ps.speedVar = 0;
            // sword_slash: 3 cols x 3 rows, 8 active frames (cell 8 is blank!)
            ps.sheetCols = 3;
            ps.sheetRows = 3;
            ps.sheetFrameCount = 8;
            ps.sheetAnimMode = SheetAnimMode.LIFETIME;
            ps.aspectRatio = 363 / 288;

            const fakeFrame = {
                uv: [0, 1, 1, 1, 0, 0, 1, 0],
                texture: null,
            } as unknown as SpriteFrame;
            (ps as any)._renderSpriteFrame = fakeFrame;
            const fakeRD = makeFakeRenderData();
            const sim = (ps as any)._simulator;
            sim.renderData = fakeRD;
            (ps as any)._assembler = { maxParticleDeltaTime: 0.25 };

            expect(ps.emitBurst(1, { x: 0, y: 0 })).toBe(1);
            // Tile aspect ratio adjusts from full sheet (363/288) to single tile (121/96)
            expect(sim.particles[0].aspectRatio).toBeCloseTo(121 / 96, 4);

            // Step to t=0.05 -> progress 0.05 -> frame 0 (col 0, row 0): u in [0, 1/3], v in [0, 1/3]
            sim.step(0.05, 1);
            expect(fakeRD.vData[3]).toBeCloseTo(0, 4);         // bl.u
            expect(fakeRD.vData[4]).toBeCloseTo(1 / 3, 4);     // bl.v
            expect(fakeRD.vData[12]).toBeCloseTo(1 / 3, 4);    // br.u
            expect(fakeRD.vData[22]).toBeCloseTo(0, 4);        // tl.v

            // Step to t=0.95 (4 x 0.225 <= maxParticleDeltaTime) -> progress 0.95 -> floor(0.95 * 8) = frame 7 -> col 1, row 2; NEVER cell 8!
            for (let i = 0; i < 4; i++) {
                sim.step(0.225, 1);
            }
            expect(fakeRD.vData[3]).toBeCloseTo(1 / 3, 4);     // bl.u (col 1)
            expect(fakeRD.vData[12]).toBeCloseTo(2 / 3, 4);    // br.u (col 1)
            expect(fakeRD.vData[22]).toBeCloseTo(2 / 3, 4);    // tl.v (row 2)
            expect(fakeRD.vData[4]).toBeCloseTo(1.0, 4);       // bl.v (row 2)

            // Verify FPS + loop mode wraps cleanly within sheetFrameCount (8) without ever sampling blank cell 8
            ps.sheetAnimMode = SheetAnimMode.FPS;
            ps.sheetFps = 10;
            ps.sheetLoop = true;
            ps.resetSystem();
            ps.stopSystem();
            expect(ps.emitBurst(1, { x: 0, y: 0 })).toBe(1);
            // Advance 0.85s -> floor(0.85 * 10) = 8 -> 8 % 8 = frame 0 (col 0, row 0)
            for (let i = 0; i < 4; i++) {
                sim.step(0.2125, 1);
            }
            expect(fakeRD.vData[3]).toBeCloseTo(0, 4);
            expect(fakeRD.vData[22]).toBeCloseTo(0, 4);

            node.destroy();
        });

        test('2.5D height/gravity/ground-bounce offsets visual Y and dampens velocity on impact', () => {
            const node = new Node('Bounce2D');
            const ps = node.addComponent(ParticleSystem2D);
            ps.custom = true;
            ps.playOnLoad = false;
            ps.emissionRate = 0;
            ps.totalParticles = 4;
            ps.life = 2.0;
            ps.lifeVar = 0;
            ps.startSize = 10;
            ps.startSizeVar = 0;
            ps.endSize = 10;
            ps.angle = 0;
            ps.angleVar = 0;
            ps.speed = 100;
            ps.speedVar = 0;
            ps.gravity.set(0, 0);
            ps.enableBounce = true;
            ps.bounceGravity = 400;
            ps.bounceDamping = 0.5;
            ps.bounceFriction = 0.75;
            ps.startHeight = 10;
            ps.startHeightVar = 0;
            ps.startHeightVel = 80;
            ps.startHeightVelVar = 0;

            const fakeRD = makeFakeRenderData();
            const sim = (ps as any)._simulator;
            sim.renderData = fakeRD;
            (ps as any)._assembler = { maxParticleDeltaTime: 0.25 };

            expect(ps.emitBurst(1, { x: 0, y: 0 })).toBe(1);
            // Step upward: dt = 0.1 -> v = 80 - 40 = 40, h = 10 + 4 = 14
            sim.step(0.1, 1);
            expect(sim.particles[0].height).toBeCloseTo(14, 3);
            // Vertex bottom-left Y = (0 + 14) - halfHeight(5) = 9
            expect(fakeRD.vData[1]).toBeCloseTo(9, 3);

            // Step until ground bounce occurs
            for (let i = 0; i < 6; i++) {
                sim.step(0.1, 1);
            }
            expect(sim.particles[0].height).toBeGreaterThanOrEqual(0);
            // Horizontal speed was damped by bounceFriction (0.75) on bounce
            expect(sim.particles[0].dir.x).toBeLessThan(100);
            node.destroy();
        });
    });

    describe('Capability B: N-pass BlitScreenPass, Bloom.softKnee & DynamicAtlasManager customMaterial guard', () => {
        test('BlitScreenPass chains 3+ materials with unique pass names, unique RTs, and camera-scoped output', () => {
            const pass = new BlitScreenPass();
            const m0 = new Material();
            const m1 = new Material();
            const m2 = new Material();
            const blitSetting = { activeMaterials: [m0, m1, m2] } as unknown as BlitScreen;
            passContext.postProcess = {
                getSetting: jest.fn(() => blitSetting),
            } as unknown as PostProcess;
            pass.lastPass = { slotName: () => 'ForwardColor_0' } as any;

            const passNames: string[] = [];
            const inputs: string[] = [];
            const outputs: string[] = [];
            jest.spyOn(passContext, 'updatePassViewPort').mockReturnValue(passContext);
            jest.spyOn(passContext, 'addRenderPass').mockImplementation((_layout, passName) => {
                passNames.push(passName);
                return passContext;
            });
            jest.spyOn(passContext, 'setPassInput').mockImplementation((inputName) => {
                inputs.push(inputName);
                return passContext;
            });
            jest.spyOn(passContext, 'addRasterView').mockImplementation((slotName) => {
                outputs.push(slotName);
                return passContext;
            });
            jest.spyOn(passContext, 'blitScreen').mockReturnValue(passContext);
            jest.spyOn(passContext, 'version').mockReturnValue(passContext);

            const cam = { name: 'WorldCamera' } as any;
            pass.render(cam, {} as any);

            expect(new Set(passNames).size).toBe(3);
            expect(new Set(outputs).size).toBe(3);
            expect(inputs[0]).toBe('ForwardColor_0');
            expect(inputs[1]).toBe(outputs[0]);
            expect(inputs[2]).toBe(outputs[1]);
            expect(pass.slotName(cam)).toBe(outputs[2]);
        });

        test('BloomPass packs Bloom.softKnee into texSize.y', () => {
            const bloomPass = new BloomPass();
            const capturedProps: Array<{ name: string; val: Vec4; passIdx: number }> = [];
            const fakeMat = {
                setProperty: jest.fn((name: string, val: Vec4, passIdx: number) => {
                    capturedProps.push({ name, val, passIdx });
                }),
            };
            jest.spyOn(bloomPass, 'material', 'get').mockReturnValue(fakeMat as any);

            const bloomSetting = new Bloom();
            bloomSetting.threshold = 0.72;
            bloomSetting.softKnee = 0.25;
            bloomSetting.iterations = 2;
            bloomSetting.intensity = 1.1;

            passContext.postProcess = {
                getSetting: jest.fn(() => bloomSetting),
            } as unknown as PostProcess;
            passContext.viewport.x = 0;
            passContext.viewport.y = 0;
            passContext.viewport.width = 960;
            passContext.viewport.height = 540;
            bloomPass.lastPass = { slotName: () => 'BlitScreenColor_1_0' } as any;

            jest.spyOn(passContext, 'addRenderPass').mockReturnValue(passContext);
            jest.spyOn(passContext, 'setPassInput').mockReturnValue(passContext);
            jest.spyOn(passContext, 'addRasterView').mockReturnValue(passContext);
            jest.spyOn(passContext, 'blitScreen').mockReturnValue(passContext);
            jest.spyOn(passContext, 'version').mockReturnValue(passContext);

            bloomPass.render({} as any, {} as any);

            const prefilterProp = capturedProps.find((p) => p.passIdx === 0 && p.name === 'texSize');
            expect(prefilterProp).toBeDefined();
            expect(prefilterProp!.val.x).toBe(0);
            expect(prefilterProp!.val.y).toBeCloseTo(0.25, 5);
            expect(prefilterProp!.val.z).toBeCloseTo(0.72, 5);
            expect(prefilterProp!.val.w).toBe(0);
        });

        test('DynamicAtlasManager skips packing sprites with customMaterial by default', () => {
            const mgr = new DynamicAtlasManager();
            mgr.enabled = true;
            const insertSpy = jest.spyOn(mgr, 'insertSpriteFrame').mockReturnValue(null);
            const fakeFrame = {
                original: null,
                packable: true,
                texture: { width: 64, height: 64 },
            } as unknown as SpriteFrame;

            mgr.packToDynamicAtlas({ customMaterial: new Material() }, fakeFrame);
            expect(insertSpy).not.toHaveBeenCalled();

            mgr.packToDynamicAtlas({ customMaterial: null }, fakeFrame);
            expect(insertSpy).toHaveBeenCalledTimes(1);

            mgr.allowCustomMaterialPacking = true;
            mgr.packToDynamicAtlas({ customMaterial: new Material() }, fakeFrame);
            expect(insertSpy).toHaveBeenCalledTimes(2);
            mgr.reset();
        });
    });

    describe('Capability C: 3D ParticleSystem TextureAnimationModule runtime safety & frameCount cap', () => {
        test('numTilesX/numTilesY do not throw when target is unbound, and frameCount caps partial-row grids', () => {
            const mod = new TextureAnimationModule();
            expect(() => {
                mod.numTilesX = 3;
                mod.numTilesY = 3;
                mod.frameCount = 8;
                mod.cycleCount = 1;
                mod.enable = true;
            }).not.toThrow();

            const curve = new CurveRange();
            curve.mode = CurveRange.Mode.Constant;
            curve.constant = 0.99;
            mod.frameOverTime = curve;

            const fakeParticle = {
                remainingLifetime: 0.01,
                startLifetime: 1.0,
                randomSeed: 1,
                startRow: 0,
                frameIndex: 0,
            } as any;
            mod.animate(fakeParticle, 0.016);
            // floor(frameIndex * 9) must stay <= 7 (never enter blank cell 8!)
            expect(Math.floor(fakeParticle.frameIndex * 9)).toBe(7);
            expect(fakeParticle.frameIndex).toBeLessThan(8 / 9);
        });

        test('ParticleSystem.textureAnimationModule setter binds target, enables module, and updates material params', () => {
            const node = new Node('PS3D');
            const ps = node.addComponent(ParticleSystem);
            const fakeProcessor = {
                enableModule: jest.fn(),
                updateMaterialParams: jest.fn(),
            };
            (ps as any).processor = fakeProcessor;

            const mod = new TextureAnimationModule();
            mod.numTilesX = 4;
            mod.numTilesY = 5;
            mod.frameCount = 17;
            mod.enable = true;

            ps.textureAnimationModule = mod;

            expect(mod.target).toBe(fakeProcessor);
            expect(fakeProcessor.enableModule).toHaveBeenCalledWith(mod.name, true, mod);
            expect(fakeProcessor.updateMaterialParams).toHaveBeenCalled();
            node.destroy();
        });
    });
});
