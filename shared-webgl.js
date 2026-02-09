// shared-webgl.js
// 原作のWebGLロジックをそのまま実装

class SharedWebGLRenderer {
    constructor(canvas, isControlPanel = false) {
        this.canvas = canvas;
        this.gl = this.canvas.getContext('webgl', {
            alpha: true,
            antialias: true,
            premultipliedAlpha: false,
            preserveDrawingBuffer: true
        });
        
        this.objects = [];
        this.selectedObject = null;
        this.objectCounter = 0;
        this.loadedImages = {};
        
        this.resizeCanvas();
        this.initWebGL();
        this.render();
        
        // リサイズイベント
        window.addEventListener('resize', () => this.resizeCanvas());
    }
    
    resizeCanvas() {
        this.canvas.width = window.innerWidth;
        this.canvas.height = window.innerHeight;
        
        if (this.gl) {
            this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        }
    }
    
    initWebGL() {
        const gl = this.gl;

        // 頂点シェーダー - 原作そのまま
        const vertexShaderSource = `
            attribute vec2 a_position;  // 0~1の正規化座標
            
            uniform vec2 u_resolution;
            uniform vec2 u_corners[4];  // 画面ピクセル座標での4点
            
            varying vec2 v_screenPos;
            
            void main() {
                // 4点のバイリニア補間で実際の画面位置を計算
                vec2 p0 = u_corners[0];
                vec2 p1 = u_corners[1];
                vec2 p2 = u_corners[2];
                vec2 p3 = u_corners[3];
                
                float u = a_position.x;
                float v = a_position.y;
                
                // バイリニア補間
                vec2 top = mix(p0, p1, u);
                vec2 bottom = mix(p3, p2, u);
                vec2 screenPos = mix(top, bottom, v);
                
                v_screenPos = screenPos;
                
                // クリップ空間に変換
                vec2 clipSpace = (screenPos / u_resolution) * 2.0 - 1.0;
                clipSpace.y *= -1.0;
                
                gl_Position = vec4(clipSpace, 0.0, 1.0);
            }
        `;

        // フラグメントシェーダー - 原作そのまま
        const fragmentShaderSource = `
            precision highp float;
            
            uniform sampler2D u_texture;
            uniform float u_opacity;
            uniform vec2 u_corners[4];  // 画面座標での4点
            
            varying vec2 v_screenPos;
            
            // 4点からパースペクティブ補間でUV座標を逆算
            vec2 computeTexCoord() {
                vec2 p0 = u_corners[0];
                vec2 p1 = u_corners[1];
                vec2 p2 = u_corners[2];
                vec2 p3 = u_corners[3];
                
                vec2 pos = v_screenPos;
                
                // 四角形内でのパラメトリック座標(u,v)を逆算
                // これは2D逆バイリニア補間
                
                // 簡易版：四角形のバウンディングボックスでの相対位置
                float minX = min(min(p0.x, p1.x), min(p2.x, p3.x));
                float maxX = max(max(p0.x, p1.x), max(p2.x, p3.x));
                float minY = min(min(p0.y, p1.y), min(p2.y, p3.y));
                float maxY = max(max(p0.y, p1.y), max(p2.y, p3.y));
                
                // Newton-Raphson法で正確なu,vを計算
                float u = (pos.x - minX) / (maxX - minX);
                float v = (pos.y - minY) / (maxY - minY);
                
                // 反復計算で精度向上
                for (int i = 0; i < 5; i++) {
                    vec2 top = mix(p0, p1, u);
                    vec2 bottom = mix(p3, p2, u);
                    vec2 estimated = mix(top, bottom, v);
                    
                    vec2 error = pos - estimated;
                    
                    // ヤコビアン近似
                    vec2 du_top = p1 - p0;
                    vec2 du_bottom = p2 - p3;
                    vec2 du = mix(du_top, du_bottom, v);
                    
                    vec2 dv = bottom - top;
                    
                    // 補正
                    float det = du.x * dv.y - du.y * dv.x;
                    if (abs(det) > 0.001) {
                        float delta_u = (error.x * dv.y - error.y * dv.x) / det;
                        float delta_v = (du.x * error.y - du.y * error.x) / det;
                        
                        u += delta_u;
                        v += delta_v;
                    }
                }
                
                return vec2(clamp(u, 0.0, 1.0), clamp(v, 0.0, 1.0));
            }
            
            void main() {
                vec2 texCoord = computeTexCoord();
                vec4 color = texture2D(u_texture, texCoord);
                gl_FragColor = vec4(color.rgb, color.a * u_opacity);
            }
        `;

        // シェーダーをコンパイル
        const vertexShader = this.createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
        const fragmentShader = this.createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);

        // プログラムを作成
        this.program = this.createProgram(gl, vertexShader, fragmentShader);

        // 属性とユニフォームの位置を取得
        this.locations = {
            position: gl.getAttribLocation(this.program, 'a_position'),
            resolution: gl.getUniformLocation(this.program, 'u_resolution'),
            corners: gl.getUniformLocation(this.program, 'u_corners'),
            texture: gl.getUniformLocation(this.program, 'u_texture'),
            opacity: gl.getUniformLocation(this.program, 'u_opacity')
        };

        // 四角形の頂点バッファを作成（0~1の正規化座標）
        this.positionBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
        const positions = [
            0, 0,
            1, 0,
            0, 1,
            1, 1
        ];
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);

        // ブレンディングを有効化
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    createShader(gl, type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error('Shader compile error:', gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        
        return shader;
    }

    createProgram(gl, vertexShader, fragmentShader) {
        const program = gl.createProgram();
        gl.attachShader(program, vertexShader);
        gl.attachShader(program, fragmentShader);
        gl.linkProgram(program);
        
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.error('Program link error:', gl.getProgramInfoLog(program));
            gl.deleteProgram(program);
            return null;
        }
        
        return program;
    }

    createTexture(img) {
        const gl = this.gl;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        
        return texture;
    }

    createProjectionObject(imageSrc, img, corners = null) {
        const maxSize = 400;
        const scale = Math.min(maxSize / img.width, maxSize / img.height);
        const width = img.width * scale;
        const height = img.height * scale;

        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;

        const obj = {
            id: ++this.objectCounter,
            imageSrc: imageSrc,
            texture: this.createTexture(img),
            width: width,
            height: height,
            corners: corners || [
                { x: centerX - width / 2, y: centerY - height / 2 },
                { x: centerX + width / 2, y: centerY - height / 2 },
                { x: centerX + width / 2, y: centerY + height / 2 },
                { x: centerX - width / 2, y: centerY + height / 2 }
            ]
        };

        this.objects.push(obj);
        return obj;
    }

    render() {
        const gl = this.gl;
        
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        
        gl.useProgram(this.program);
        
        // 解像度を設定
        gl.uniform2f(this.locations.resolution, this.canvas.width, this.canvas.height);
        
        // 各オブジェクトを描画
        for (const obj of this.objects) {
            // 4点座標を直接設定（画面ピクセル座標）
            const corners = new Float32Array(8);
            for (let i = 0; i < 4; i++) {
                corners[i * 2] = obj.corners[i].x;
                corners[i * 2 + 1] = obj.corners[i].y;
            }
            gl.uniform2fv(this.locations.corners, corners);
            
            // 不透明度
            gl.uniform1f(this.locations.opacity, obj === this.selectedObject && this.isControlPanel ? 1.0 : 0.8);
            
            // テクスチャを設定
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, obj.texture);
            gl.uniform1i(this.locations.texture, 0);
            
            // 頂点座標
            gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
            gl.enableVertexAttribArray(this.locations.position);
            gl.vertexAttribPointer(this.locations.position, 2, gl.FLOAT, false, 0, 0);
            
            // 描画
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        
        requestAnimationFrame(() => this.render());
    }

    addImageFromFile(file) {
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const imageSrc = e.target.result;
                    this.loadedImages[imageSrc] = { width: img.width, height: img.height, element: img };
                    const obj = this.createProjectionObject(imageSrc, img);
                    resolve(obj);
                };
                img.src = e.target.result;
            };
            reader.readAsDataURL(file);
        });
    }

    addImageFromData(imageSrc, corners = null) {
        return new Promise((resolve) => {
            if (this.loadedImages[imageSrc]) {
                const imgData = this.loadedImages[imageSrc];
                const obj = this.createProjectionObject(imageSrc, imgData.element, corners);
                resolve(obj);
                return;
            }

            const img = new Image();
            img.onload = () => {
                this.loadedImages[imageSrc] = { width: img.width, height: img.height, element: img };
                const obj = this.createProjectionObject(imageSrc, img, corners);
                resolve(obj);
            };
            img.src = imageSrc;
        });
    }

    deleteObject(objectId) {
        const index = this.objects.findIndex(o => o.id === objectId);
        if (index > -1) {
            const obj = this.objects[index];
            this.gl.deleteTexture(obj.texture);
            this.objects.splice(index, 1);
            
            if (this.selectedObject === obj) {
                this.selectedObject = null;
            }
            return true;
        }
        return false;
    }

    updateObjectCorners(objectId, corners) {
        const obj = this.objects.find(o => o.id === objectId);
        if (obj) {
            for (let i = 0; i < 4; i++) {
                obj.corners[i] = { ...corners[i] };
            }
            return true;
        }
        return false;
    }

    resetObject(objectId) {
        const obj = this.objects.find(o => o.id === objectId);
        if (obj) {
            const centerX = this.canvas.width / 2;
            const centerY = this.canvas.height / 2;

            obj.corners = [
                { x: centerX - obj.width / 2, y: centerY - obj.height / 2 },
                { x: centerX + obj.width / 2, y: centerY - obj.height / 2 },
                { x: centerX + obj.width / 2, y: centerY + obj.height / 2 },
                { x: centerX - obj.width / 2, y: centerY + obj.height / 2 }
            ];
            return true;
        }
        return false;
    }

    selectObject(objectId) {
        const obj = this.objects.find(o => o.id === objectId);
        if (obj) {
            this.selectedObject = obj;
            return obj;
        }
        return null;
    }

    getState() {
        return this.objects.map(obj => ({
            id: obj.id,
            imageSrc: obj.imageSrc,
            corners: obj.corners.map(corner => ({ ...corner }))
        }));
    }

    async setState(state) {
        // 現在のオブジェクトをクリア
        this.objects.forEach(obj => {
            this.gl.deleteTexture(obj.texture);
        });
        this.objects = [];
        this.objectCounter = 0;
        this.selectedObject = null;

        // 新しい状態を設定
        for (const item of state) {
            await this.addImageFromData(item.imageSrc, item.corners);
        }
    }
}