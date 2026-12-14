/** @odoo-module **/
import { Component } from "@odoo/owl";

    export class CategorySummaryReceipt extends Component {

        static template = 'CategorySummaryReceipt';
        static props = {
            data:{ type: Object },
        }

        setup() {
            super.setup();
        }
    }
